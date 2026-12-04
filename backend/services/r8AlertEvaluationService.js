import { sql } from "../config/neon.js";
import { parseDurationMs } from "../utils/duration.js";
import { toBstIso, toBstLabel } from "./r8CounterResetService.js";

/**
 * Evaluate all 4 burn-rate tiers from R1's configured `slo_configs.ladder`
 * over 1-minute counters and persist alert state transitions in `history_events`.
 */
export async function evaluateFourTierAlerts({
  serviceId,
  scenarioId = "LIVE",
  minuteBuckets = [],
  ladder = [],
  objective = 99.9,
  referenceTime = new Date(),
  lowTrafficGuard = null,
  noDataAlert = null,
  persist = false,
}) {
  const allowedErrorRate = 1 - Number(objective) / 100;
  const refMs = new Date(referenceTime).getTime();
  const sortedLadder = [...ladder].sort((a, b) => Number(a.tier) - Number(b.tier));
  const suppressAggregate = Boolean(lowTrafficGuard?.suppress_aggregate_alerts);

  const tiers = [];
  let highestTriggered = null;

  for (const entry of sortedLadder) {
    const longMs = parseDurationMs(entry.long);
    const shortMs = parseDurationMs(entry.short);
    const threshold = Number(entry.factor);

    const longBuckets = minuteBuckets.filter((b) => {
      const t = new Date(b.minute_utc).getTime();
      return t >= refMs - longMs && t <= refMs;
    });
    const shortBuckets = minuteBuckets.filter((b) => {
      const t = new Date(b.minute_utc).getTime();
      return t >= refMs - shortMs && t <= refMs;
    });

    const longReq = longBuckets.reduce((s, b) => s + b.requests, 0);
    const longErr = longBuckets.reduce((s, b) => s + b.errors, 0);
    const shortReq = shortBuckets.reduce((s, b) => s + b.requests, 0);
    const shortErr = shortBuckets.reduce((s, b) => s + b.errors, 0);

    if (longReq === 0 || shortReq === 0) {
      tiers.push({
        tier: Number(entry.tier),
        long_window: entry.long,
        short_window: entry.short,
        threshold,
        long_requests: longReq,
        short_requests: shortReq,
        long_burn_rate: null,
        short_burn_rate: null,
        long_passed: false,
        short_passed: false,
        triggered: false,
        failure_cause: "INSUFFICIENT_DATA",
        status: noDataAlert?.status === "FIRING" ? "NO_DATA" : "INSUFFICIENT_DATA",
      });
      continue;
    }

    const longBurn = allowedErrorRate > 0 ? Number(((longErr / longReq) / allowedErrorRate).toFixed(2)) : 0;
    const shortBurn = allowedErrorRate > 0 ? Number(((shortErr / shortReq) / allowedErrorRate).toFixed(2)) : 0;

    const longBreached = longBurn >= threshold;
    const shortBreached = shortBurn >= threshold;
    const rawTriggered = longBreached && shortBreached;
    const triggered = suppressAggregate ? false : rawTriggered;

    let failureCause = "NO_BREACH";
    if (suppressAggregate && rawTriggered) {
      failureCause = "LOW_TRAFFIC_SUPPRESSED";
    } else if (longBreached && shortBreached) {
      failureCause = "BOTH_WINDOWS_BREACHED";
    } else if (longBreached) {
      failureCause = "LONG_WINDOW_ONLY";
    } else if (shortBreached) {
      failureCause = "SHORT_WINDOW_ONLY";
    }

    const tierEval = {
      tier: Number(entry.tier),
      long_window: entry.long,
      short_window: entry.short,
      threshold,
      long_requests: longReq,
      short_requests: shortReq,
      long_burn_rate: longBurn,
      short_burn_rate: shortBurn,
      long_passed: longBreached,
      short_passed: shortBreached,
      triggered,
      raw_breach: rawTriggered,
      failure_cause: failureCause,
      status: triggered ? "BREACHING" : suppressAggregate ? "INSUFFICIENT_TRAFFIC" : "HEALTHY",
    };

    if (triggered && !highestTriggered) {
      highestTriggered = tierEval;
    }
    tiers.push(tierEval);
  }

  let overallStatus = "HEALTHY";
  if (noDataAlert?.status === "FIRING" && minuteBuckets.length === 0) {
    overallStatus = "NO_DATA";
  } else if (lowTrafficGuard?.status === "INSUFFICIENT_TRAFFIC") {
    overallStatus = "INSUFFICIENT_TRAFFIC";
  } else if (highestTriggered) {
    overallStatus = "BREACHING";
  } else if (tiers.every((t) => t.status === "INSUFFICIENT_DATA" || t.status === "NO_DATA")) {
    overallStatus = "INSUFFICIENT_DATA";
  }

  // Track & persist alert state transitions cleanly in history_events
  const prevEvents = serviceId
    ? await sql.query(
        `SELECT id, event_type, summary, metadata, created_at
         FROM history_events
         WHERE service_id = $1
           AND event_type IN ('r8_alert_firing', 'r8_alert_cleared', 'r8_no_data_firing', 'r8_no_data_cleared')
           AND COALESCE(metadata->>'scenario_id', 'LIVE') = $2
         ORDER BY created_at DESC
         LIMIT 20`,
        [serviceId, scenarioId]
      )
    : [];

  const lastBurnEv = prevEvents.find((e) => e.event_type === "r8_alert_firing" || e.event_type === "r8_alert_cleared");
  const lastNoDataEv = prevEvents.find((e) => e.event_type === "r8_no_data_firing" || e.event_type === "r8_no_data_cleared");
  const transitions = [];

  if (persist && serviceId) {
    if (highestTriggered && lastBurnEv?.event_type !== "r8_alert_firing") {
      const evType = "r8_alert_firing";
      const summary = `R8 Tier ${highestTriggered.tier} alert FIRING (${highestTriggered.long_window}=${highestTriggered.long_burn_rate}x, ${highestTriggered.short_window}=${highestTriggered.short_burn_rate}x >= ${highestTriggered.threshold}x)`;
      const meta = { scenario_id: scenarioId, tier: highestTriggered.tier, burn_rate: highestTriggered, evaluated_at_bst: toBstIso(referenceTime) };
      await sql.query(
        `INSERT INTO history_events (service_id, event_type, actor, summary, metadata) VALUES ($1, $2, 'r8-alert-engine', $3, $4::jsonb)`,
        [serviceId, evType, summary, JSON.stringify(meta)]
      );
      transitions.push({ event_type: evType, summary, at_bst: toBstLabel(referenceTime) });
    } else if (!highestTriggered && lastBurnEv?.event_type === "r8_alert_firing" && overallStatus === "HEALTHY") {
      const evType = "r8_alert_cleared";
      const summary = `R8 burn-rate alert CLEARED for scenario ${scenarioId}`;
      const meta = { scenario_id: scenarioId, evaluated_at_bst: toBstIso(referenceTime) };
      await sql.query(
        `INSERT INTO history_events (service_id, event_type, actor, summary, metadata) VALUES ($1, $2, 'r8-alert-engine', $3, $4::jsonb)`,
        [serviceId, evType, summary, JSON.stringify(meta)]
      );
      transitions.push({ event_type: evType, summary, at_bst: toBstLabel(referenceTime) });
    }

    if (noDataAlert?.status === "FIRING" && lastNoDataEv?.event_type !== "r8_no_data_firing") {
      const evType = "r8_no_data_firing";
      const summary = `R8 NO_DATA alert FIRING: ${noDataAlert.reason}`;
      const meta = { scenario_id: scenarioId, no_data_alert: noDataAlert, evaluated_at_bst: toBstIso(referenceTime) };
      await sql.query(
        `INSERT INTO history_events (service_id, event_type, actor, summary, metadata) VALUES ($1, $2, 'r8-alert-engine', $3, $4::jsonb)`,
        [serviceId, evType, summary, JSON.stringify(meta)]
      );
      transitions.push({ event_type: evType, summary, at_bst: toBstLabel(referenceTime) });
    } else if (noDataAlert?.status !== "FIRING" && lastNoDataEv?.event_type === "r8_no_data_firing") {
      const evType = "r8_no_data_cleared";
      const summary = `R8 NO_DATA alert RECOVERED for scenario ${scenarioId}`;
      const meta = { scenario_id: scenarioId, evaluated_at_bst: toBstIso(referenceTime) };
      await sql.query(
        `INSERT INTO history_events (service_id, event_type, actor, summary, metadata) VALUES ($1, $2, 'r8-alert-engine', $3, $4::jsonb)`,
        [serviceId, evType, summary, JSON.stringify(meta)]
      );
      transitions.push({ event_type: evType, summary, at_bst: toBstLabel(referenceTime) });
    }
  }

  return {
    overall_status: overallStatus,
    triggered_tier: highestTriggered,
    tiers,
    transitions,
    history: prevEvents.map((e) => ({
      ...e,
      created_at_bst: toBstIso(e.created_at),
      created_at_bst_label: toBstLabel(e.created_at),
    })),
    evaluated_at_utc: new Date(referenceTime).toISOString(),
    evaluated_at_bst: toBstIso(referenceTime),
  };
}
