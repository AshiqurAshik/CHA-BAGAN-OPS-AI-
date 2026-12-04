import { sql } from "../config/neon.js";
import { parseDurationMs } from "../utils/duration.js";
import { withOtelSpan } from "../config/otel.js";
import { computeLatencyPercentiles, getSharedServiceTelemetry } from "./sharedTelemetryService.js";

const SUCCESS_OUTCOMES = new Set(["success", "ok", "200"]);

export function isExclusionEnabled(exclusions, id) {
  if (!Array.isArray(exclusions)) return false;
  const entry = exclusions.find((item) => item.id === id);
  return Boolean(entry && entry.enabled);
}

export function isScenarioC(scenarioId) {
  if (!scenarioId) return false;
  const normalized = String(scenarioId).trim().toUpperCase();
  return normalized === "TEST_C" || normalized === "SCENARIO_C";
}

/**
 * Classify raw request observations into eligible & excluded buckets.
 * Scenario C overrides canary and rate_limited exclusions so they count as real user failures.
 */
export function classifyObservations(observations, exclusions = [], scenarioId = null) {
  const scenarioCOverride = isScenarioC(scenarioId);
  const excludeCanary = !scenarioCOverride && isExclusionEnabled(exclusions, "canary");
  const excludeRateLimited = !scenarioCOverride && isExclusionEnabled(exclusions, "rate_limited");
  const excludeRetry = isExclusionEnabled(exclusions, "retry_of_fail");

  const counts = {
    total_requests: observations.length,
    eligible_requests: 0,
    successful_requests: 0,
    failed_requests: 0,
    excluded_canary: 0,
    excluded_mesh_rejected: 0,
    excluded_retry: 0,
    total_excluded: 0,
  };

  for (const obs of observations) {
    if (excludeRetry && Number(obs.attempt_number) > 1) {
      counts.excluded_retry += 1;
      counts.total_excluded += 1;
      continue;
    }
    if (excludeCanary && Boolean(obs.is_canary)) {
      counts.excluded_canary += 1;
      counts.total_excluded += 1;
      continue;
    }
    if (excludeRateLimited && Boolean(obs.mesh_rejected)) {
      counts.excluded_mesh_rejected += 1;
      counts.total_excluded += 1;
      continue;
    }

    counts.eligible_requests += 1;
    const outcome = String(obs.outcome || "").toLowerCase();
    // In Scenario C, canary or mesh-rejected requests are real user failures unless explicitly successful
    if (scenarioCOverride && (Boolean(obs.is_canary) || Boolean(obs.mesh_rejected))) {
      counts.failed_requests += 1;
    } else if (SUCCESS_OUTCOMES.has(outcome)) {
      counts.successful_requests += 1;
    } else {
      counts.failed_requests += 1;
    }
  }

  return counts;
}

/**
 * Compute SLI, Error Rate, and Rolling Error Budget from classified counts.
 */
export function calculateSliAndBudget(counts, objective, windowDays) {
  const target = Number(objective);
  const eligible = counts.eligible_requests;

  if (eligible === 0) {
    return {
      status: "insufficient_data",
      sli_percentage: null,
      error_rate_percentage: null,
      slo_target: target,
      meets_slo: null,
      window_days: Number(windowDays),
      error_budget: {
        allowed_failures: 0,
        consumed_failures: 0,
        remaining_failures: 0,
        consumption_percentage: null,
        status: "insufficient_data",
      },
    };
  }

  const sli = (counts.successful_requests / eligible) * 100;
  const errorRate = 100 - sli;
  const allowedErrorRatio = 1 - target / 100;
  const allowedFailures = eligible * allowedErrorRatio;
  const consumedFailures = counts.failed_requests;
  const remainingFailures = allowedFailures - consumedFailures;
  const consumptionPct =
    allowedFailures > 0 ? (consumedFailures / allowedFailures) * 100 : consumedFailures > 0 ? 100 : 0;

  let budgetStatus = "healthy";
  if (remainingFailures < 0) {
    budgetStatus = "exhausted";
  } else if (consumptionPct >= 80) {
    budgetStatus = "warning";
  }

  return {
    status: sli >= target ? "healthy" : "breached",
    sli_percentage: Number(sli.toFixed(4)),
    error_rate_percentage: Number(errorRate.toFixed(4)),
    slo_target: target,
    meets_slo: sli >= target,
    window_days: Number(windowDays),
    error_budget: {
      allowed_failures: Number(allowedFailures.toFixed(2)),
      consumed_failures: consumedFailures,
      remaining_failures: Number(remainingFailures.toFixed(2)),
      consumption_percentage: Number(consumptionPct.toFixed(2)),
      status: budgetStatus,
    },
  };
}

/**
 * Evaluate multi-window burn rate across all tiers in the database ladder.
 * A tier triggers ONLY when BOTH long-window and short-window burn rates >= factor.
 */
export function evaluateBurnRateLadder(
  observations,
  exclusions,
  scenarioId,
  objective,
  ladder = [],
  referenceTime = new Date()
) {
  const allowedErrorRate = 1 - Number(objective) / 100;
  const refMs = new Date(referenceTime).getTime();

  const sortedLadder = [...ladder].sort((a, b) => Number(a.tier) - Number(b.tier));
  const tiers = [];
  let triggeredTier = null;

  for (const entry of sortedLadder) {
    const longMs = parseDurationMs(entry.long);
    const shortMs = parseDurationMs(entry.short);
    const threshold = Number(entry.factor);

    const longObs = observations.filter((o) => {
      const t = new Date(o.observed_at).getTime();
      return t >= refMs - longMs && t <= refMs;
    });
    const shortObs = observations.filter((o) => {
      const t = new Date(o.observed_at).getTime();
      return t >= refMs - shortMs && t <= refMs;
    });

    const longCounts = classifyObservations(longObs, exclusions, scenarioId);
    const shortCounts = classifyObservations(shortObs, exclusions, scenarioId);

    if (longCounts.eligible_requests === 0 || shortCounts.eligible_requests === 0) {
      tiers.push({
        tier: Number(entry.tier),
        long_window: entry.long,
        short_window: entry.short,
        threshold,
        long_burn_rate: null,
        short_burn_rate: null,
        triggered: false,
        status: "insufficient_data",
      });
      continue;
    }

    const longErrorRate = longCounts.failed_requests / longCounts.eligible_requests;
    const shortErrorRate = shortCounts.failed_requests / shortCounts.eligible_requests;

    const longBurnRate = allowedErrorRate > 0 ? longErrorRate / allowedErrorRate : 0;
    const shortBurnRate = allowedErrorRate > 0 ? shortErrorRate / allowedErrorRate : 0;

    const triggered = longBurnRate >= threshold && shortBurnRate >= threshold;
    if (triggered && !triggeredTier) {
      triggeredTier = {
        tier: Number(entry.tier),
        long_window: entry.long,
        short_window: entry.short,
        threshold,
        long_burn_rate: Number(longBurnRate.toFixed(2)),
        short_burn_rate: Number(shortBurnRate.toFixed(2)),
      };
    }

    tiers.push({
      tier: Number(entry.tier),
      long_window: entry.long,
      short_window: entry.short,
      threshold,
      long_burn_rate: Number(longBurnRate.toFixed(2)),
      short_burn_rate: Number(shortBurnRate.toFixed(2)),
      triggered,
      status: triggered ? "triggered" : "ok",
    });
  }

  const hasAnyData = tiers.some((t) => t.status !== "insufficient_data");
  return {
    alert_status: triggeredTier ? "firing" : hasAnyData ? "ok" : "insufficient_data",
    triggered_tier: triggeredTier,
    tiers,
  };
}

export async function getMonitoredServices() {
  return sql.query(
    `SELECT id, service_name, service_type, description, is_monitored, created_at
     FROM services
     WHERE is_monitored = true
     ORDER BY service_name ASC`
  );
}

export async function getAvailableScenarios() {
  const rows = await sql.query(
    `SELECT DISTINCT scenario_id FROM request_observations ORDER BY scenario_id ASC`
  );
  return rows.map((r) => r.scenario_id);
}

export async function getActiveSloConfig(serviceId) {
  const rows = await sql.query(
    `SELECT id, service_id, objective, window_days, exclusions, page_burn_rate, page_windows, ladder, is_active, created_at, updated_at
     FROM slo_configs
     WHERE service_id = $1 AND is_active = true
     ORDER BY updated_at DESC
     LIMIT 1`,
    [serviceId]
  );
  return rows[0] || null;
}

export async function updateSloConfig(serviceId, updates) {
  const existing = await getActiveSloConfig(serviceId);
  if (!existing) return null;

  const objective = updates.objective ?? existing.objective;
  const windowDays = updates.window_days ?? existing.window_days;
  const exclusions = updates.exclusions ? JSON.stringify(updates.exclusions) : JSON.stringify(existing.exclusions);
  const ladder = updates.ladder ? JSON.stringify(updates.ladder) : JSON.stringify(existing.ladder);

  const rows = await sql.query(
    `UPDATE slo_configs
     SET objective = $1,
         window_days = $2,
         exclusions = $3::jsonb,
         ladder = $4::jsonb,
         updated_at = NOW()
     WHERE id = $5
     RETURNING id, service_id, objective, window_days, exclusions, page_burn_rate, page_windows, ladder, is_active, created_at, updated_at`,
    [objective, windowDays, exclusions, ladder, existing.id]
  );
  return rows[0];
}

export async function saveMetricSeriesIdempotent(metrics) {
  for (const m of metrics) {
    await sql.query(
      `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (metric_name, window_start, window_end, labels)
       DO UPDATE SET value = EXCLUDED.value`,
      [m.metric_name, m.value, JSON.stringify(m.labels), m.window_start, m.window_end]
    );
  }
}

export async function ensureBurnRateIncident({ serviceId, scenarioId, burnRateResult, sliResult }) {
  if (!burnRateResult.triggered_tier) return null;

  const tier = burnRateResult.triggered_tier.tier;
  const severity = tier === 1 ? "SEV-1" : tier === 2 ? "SEV-2" : "SEV-3";
  const reason = `SLO Burn Rate Tier ${tier} triggered (${burnRateResult.triggered_tier.long_window}=${burnRateResult.triggered_tier.long_burn_rate}x, ${burnRateResult.triggered_tier.short_window}=${burnRateResult.triggered_tier.short_burn_rate}x >= ${burnRateResult.triggered_tier.threshold}x)`;

  const activeRows = await sql.query(
    `SELECT id, incident_code, severity, status
     FROM incidents
     WHERE service_id = $1 AND status <> 'RESOLVED'
     ORDER BY detected_at DESC
     LIMIT 1`,
    [serviceId]
  );

  if (activeRows.length > 0) {
    return { created: false, incident: activeRows[0] };
  }

  const code = `INC-${Date.now().toString().slice(-6)}`;
  const inserted = await sql.query(
    `INSERT INTO incidents (
       incident_code, service_id, title, summary, severity, severity_reason, status,
       error_budget_consumed, error_budget_remaining, detected_at
     ) VALUES ($1, $2, $3, $4, $5, $6, 'DETECTED', $7, $8, NOW())
     RETURNING id, incident_code, service_id, title, severity, status, detected_at`,
    [
      code,
      serviceId,
      `SLO Burn Rate Tier ${tier} Alert (${scenarioId || "LIVE"})`,
      reason,
      severity,
      reason,
      sliResult.error_budget.consumed_failures,
      sliResult.error_budget.remaining_failures,
    ]
  );

  const incident = inserted[0];
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'slo_burn_rate_alert', 'r1-slo-engine', $3, $4::jsonb)`,
    [
      incident.id,
      serviceId,
      reason,
      JSON.stringify({ scenario_id: scenarioId || "LIVE", tier, burn_rate: burnRateResult.triggered_tier }),
    ]
  );

  return { created: true, incident };
}

export async function evaluateServiceSlo({
  serviceId,
  scenarioId = null,
  persist = true,
  latencyObjectiveMs = null,
} = {}) {
  return withOtelSpan(
    "r1.evaluateServiceSlo",
    { "service.id": serviceId, "deployment.environment": scenarioId || "LIVE" },
    async () => {
      const config = await getActiveSloConfig(serviceId);
      if (!config) {
        return null;
      }

      const effectiveScenario = scenarioId || "LIVE";
      const windowDays = Number(config.window_days);
      const [obsRows, shared] = await Promise.all([
        scenarioId
          ? sql.query(
              `SELECT id, scenario_id, request_id, service_id, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
               FROM request_observations
               WHERE service_id = $1 AND scenario_id = $2
               ORDER BY observed_at ASC`,
              [serviceId, scenarioId]
            )
          : sql.query(
              `SELECT id, scenario_id, request_id, service_id, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
               FROM request_observations
               WHERE service_id = $1 AND scenario_id = 'LIVE' AND observed_at >= NOW() - ($2 || ' days')::interval
               ORDER BY observed_at ASC`,
              [serviceId, String(windowDays)]
            ),
        getSharedServiceTelemetry({ serviceId, scenarioId: effectiveScenario, range: "all" }).catch(() => null),
      ]);

      const usingSharedFallback = obsRows.length === 0 && (shared?.requests?.total || 0) > 0;
      const latestSharedTime =
        usingSharedFallback && shared.timeline?.length > 0
          ? new Date(shared.timeline[shared.timeline.length - 1].minute_utc)
          : null;

      const referenceTime =
        obsRows.length > 0
          ? new Date(obsRows[obsRows.length - 1].observed_at)
          : latestSharedTime || new Date();
      const windowStart = new Date(referenceTime.getTime() - windowDays * 24 * 60 * 60 * 1000);

      let classification = classifyObservations(obsRows, config.exclusions, scenarioId);
      let sliResult = calculateSliAndBudget(classification, config.objective, windowDays);
      let burnRateResult = evaluateBurnRateLadder(
        obsRows,
        config.exclusions,
        scenarioId,
        config.objective,
        config.ladder,
        referenceTime
      );

      if (usingSharedFallback) {
        classification = {
          eligible_requests: shared.requests.total,
          successful_requests: shared.requests.successful,
          failed_requests: shared.requests.failed,
          excluded_canary: 0,
          excluded_rate_limited: 0,
          excluded_retries: 0,
          total_observations: shared.requests.total,
          telemetry_source: "metric_series",
        };
        sliResult = calculateSliAndBudget(classification, config.objective, windowDays);
        // Evaluate burn rate over synthesized per-minute shared buckets
        const errorBudgetRatio = (100 - Number(config.objective)) / 100;
        const tiers = (config.ladder || []).map((tierCfg) => {
          const longMs = parseDurationMs(tierCfg.long);
          const shortMs = parseDurationMs(tierCfg.short);
          const calcWindow = (winMs) => {
            const cutoff = referenceTime.getTime() - winMs;
            const winBuckets = (shared.timeline || []).filter((b) => new Date(b.minute_utc).getTime() >= cutoff);
            const tot = winBuckets.reduce((s, b) => s + (b.requests || 0), 0);
            const fail = winBuckets.reduce((s, b) => s + (b.errors || 0), 0);
            if (tot === 0) return { eligible: 0, failed: 0, burn_rate: 0 };
            return {
              eligible: tot,
              failed: fail,
              burn_rate: Number(((fail / tot) / Math.max(errorBudgetRatio, 1e-9)).toFixed(2)),
            };
          };
          const lStats = calcWindow(longMs);
          const sStats = calcWindow(shortMs);
          const triggered =
            lStats.eligible > 0 &&
            sStats.eligible > 0 &&
            lStats.burn_rate >= Number(tierCfg.factor) &&
            sStats.burn_rate >= Number(tierCfg.factor);
          return {
            tier: tierCfg.tier,
            long_window: tierCfg.long,
            short_window: tierCfg.short,
            threshold: Number(tierCfg.factor),
            long_burn_rate: lStats.burn_rate,
            short_burn_rate: sStats.burn_rate,
            long_eligible: lStats.eligible,
            short_eligible: sStats.eligible,
            triggered,
            action: tierCfg.tier <= 2 ? "PAGE" : "TICKET",
          };
        });
        burnRateResult = {
          tiers,
          triggered_tier: tiers.find((t) => t.triggered) || null,
          alert_active: tiers.some((t) => t.triggered),
        };
      }

      const latencyDist =
        shared?.latency?.status === "OK"
          ? shared.latency
          : computeLatencyPercentiles(obsRows.map((o) => o.latency_ms).filter((v) => v != null));

      const latencyEval = {
        ...latencyDist,
        objective_ms: latencyObjectiveMs,
        meets_slo:
          latencyObjectiveMs !== null && latencyDist.p95_ms !== null
            ? latencyDist.p95_ms <= latencyObjectiveMs
            : null,
        status:
          latencyDist.p95_ms === null
            ? "NO_DATA"
            : latencyObjectiveMs !== null
            ? latencyDist.p95_ms <= latencyObjectiveMs
              ? "HEALTHY"
              : "BREACHING"
            : "OBSERVED",
      };

      let incidentResult = null;
      if (persist && sliResult.status !== "insufficient_data") {
        const baseLabels = {
          service_id: serviceId,
          scenario_id: effectiveScenario,
          window: `${windowDays}d`,
        };
        const metricsToSave = [
          { metric_name: "sli", value: sliResult.sli_percentage, labels: baseLabels, window_start: windowStart, window_end: referenceTime },
          { metric_name: "error_rate", value: sliResult.error_rate_percentage, labels: baseLabels, window_start: windowStart, window_end: referenceTime },
          { metric_name: "error_budget_remaining", value: sliResult.error_budget.remaining_failures, labels: baseLabels, window_start: windowStart, window_end: referenceTime },
          { metric_name: "eligible_requests", value: classification.eligible_requests, labels: baseLabels, window_start: windowStart, window_end: referenceTime },
          { metric_name: "failed_requests", value: classification.failed_requests, labels: baseLabels, window_start: windowStart, window_end: referenceTime },
        ];
        if (burnRateResult.triggered_tier) {
          metricsToSave.push({
            metric_name: "burn_rate",
            value: burnRateResult.triggered_tier.short_burn_rate,
            labels: { ...baseLabels, tier: burnRateResult.triggered_tier.tier },
            window_start: windowStart,
            window_end: referenceTime,
          });
          incidentResult = await ensureBurnRateIncident({ serviceId, scenarioId, burnRateResult, sliResult });
        }
        await saveMetricSeriesIdempotent(metricsToSave);
      }

      // Build time-series buckets with availability SLI + latency percentiles
      const timeSeries = [];
      if (usingSharedFallback) {
        for (const b of shared.timeline || []) {
          timeSeries.push({
            timestamp: b.minute_utc,
            sli: b.sli_percentage ?? 100,
            eligible: b.requests,
            failed: b.errors,
            p50_ms: b.p50_ms,
            p95_ms: b.p95_ms,
            p99_ms: b.p99_ms,
          });
        }
      } else {
        const bucketMap = new Map();
        for (const obs of obsRows) {
          const d = new Date(obs.observed_at);
          d.setMinutes(Math.floor(d.getMinutes() / 15) * 15, 0, 0);
          const key = d.toISOString();
          if (!bucketMap.has(key)) bucketMap.set(key, []);
          bucketMap.get(key).push(obs);
        }
        for (const [timestamp, bucketObs] of bucketMap.entries()) {
          const c = classifyObservations(bucketObs, config.exclusions, scenarioId);
          if (c.eligible_requests > 0) {
            const sli = Number(((c.successful_requests / c.eligible_requests) * 100).toFixed(2));
            const lp = computeLatencyPercentiles(bucketObs.map((o) => o.latency_ms).filter((v) => v != null));
            timeSeries.push({
              timestamp,
              sli,
              eligible: c.eligible_requests,
              failed: c.failed_requests,
              p50_ms: lp.p50_ms,
              p95_ms: lp.p95_ms,
              p99_ms: lp.p99_ms,
            });
          }
        }
      }

      return {
        service_id: serviceId,
        scenario_id: effectiveScenario,
        evaluated_at: referenceTime.toISOString(),
        telemetry_source: usingSharedFallback ? "metric_series" : obsRows.length > 0 ? "request_observations" : "NO_DATA",
        config: {
          objective: Number(config.objective),
          window_days: windowDays,
          latency_objective_ms: latencyObjectiveMs,
          exclusions: config.exclusions,
          ladder: config.ladder,
        },
        classification,
        sli: sliResult,
        latency: latencyEval,
        burn_rate: burnRateResult,
        incident: incidentResult,
        time_series: timeSeries,
      };
    }
  );
}
