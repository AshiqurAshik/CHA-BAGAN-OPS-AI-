import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { R6_CONFIG } from "../config/r6.config.js";
import { withOtelSpan } from "../config/otel.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { computeLatencyPercentiles } from "./sharedTelemetryService.js";
import { calculateSliAndBudget, classifyObservations, getActiveSloConfig } from "./sloService.js";
import { evaluateAdvancedSlo } from "./r8SloEvaluationService.js";

/**
 * Pure deterministic hold-period & cause/symptom evaluator.
 * Reuses R1's classifyObservations & calculateSliAndBudget.
 */
export function evaluatePostActionRecovery({
  postActionObservations = [],
  exclusions = [],
  scenarioId = null,
  objective = 99.9,
  windowDays = 30,
  latencyObjectiveMs = null,
  holdPeriodSeconds = R6_CONFIG.hold_period,
  causeRemoved = true,
  attemptNumber = 1,
  maxAttempts = R6_CONFIG.max_verification_attempts,
  sliBefore = null,
}) {
  if (postActionObservations.length === 0) {
    return {
      decision: "INSUFFICIENT_DATA",
      outcome: "insufficient_data",
      cause_removed: causeRemoved,
      symptom_resolved: false,
      sli_before: sliBefore,
      sli_after: null,
      error_rate_after: null,
      attempt_consumed: false,
      next_status: "VERIFYING",
      reason: "No post-action telemetry available after execution timestamp (attempt not consumed; incident stays in VERIFYING).",
      checks: [
        { name: "R5 execution successful", status: "PASS" },
        { name: "Fresh telemetry available", status: "INSUFFICIENT DATA" },
        { name: "SLO conditions satisfied", status: "INSUFFICIENT DATA" },
      ],
    };
  }

  const sorted = [...postActionObservations].sort(
    (a, b) => new Date(a.observed_at).getTime() - new Date(b.observed_at).getTime()
  );

  const overallCls = classifyObservations(sorted, exclusions, scenarioId);
  const overallSli = calculateSliAndBudget(overallCls, objective, windowDays);

  const mid = Math.floor(sorted.length / 2);
  const tailObs = sorted.slice(mid);
  const tailCls = classifyObservations(tailObs, exclusions, scenarioId);
  const tailSli = calculateSliAndBudget(tailCls, objective, windowDays);

  const overallRecovered = overallSli.meets_slo === true;
  const tailRecovered = tailSli.meets_slo === true;
  const bouncing = overallRecovered && !tailRecovered;

  const latStats = computeLatencyPercentiles(
    sorted.map((o) => o.latency_ms).filter((v) => v != null)
  );
  const tailLatStats = computeLatencyPercentiles(
    tailObs.map((o) => o.latency_ms).filter((v) => v != null)
  );
  const latencyObj =
    latencyObjectiveMs !== null && Number.isFinite(Number(latencyObjectiveMs))
      ? Number(latencyObjectiveMs)
      : null;
  const latencyRecovered =
    latencyObj === null
      ? true
      : latStats.p95_ms !== null && latStats.p95_ms <= latencyObj &&
        (tailLatStats.p95_ms === null || tailLatStats.p95_ms <= latencyObj);

  const symptomResolved = Boolean(overallRecovered && tailRecovered && latencyRecovered);
  const verified = Boolean(causeRemoved && symptomResolved);

  const improved =
    sliBefore !== null &&
    overallSli.sli_percentage !== null &&
    overallSli.sli_percentage > sliBefore;

  let decision = "RECOVERED";
  let nextStatus = "VERIFYING";
  let reason = latencyObj
    ? `SLO availability (${overallSli.sli_percentage}%) and latency (p95=${latStats.p95_ms}ms <= ${latencyObj}ms) objectives met throughout the hold period.`
    : "SLO objective met throughout the hold period.";

  if (bouncing) {
    decision = "PARTIALLY_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = `Bouncing recovery: SLI recovered initially but dropped to ${tailSli.sli_percentage}% before hold period (${holdPeriodSeconds}s) ended.`;
  } else if (!overallRecovered || !tailRecovered) {
    decision = causeRemoved ? "CAUSE_REMOVED_SYMPTOM_PERSISTS" : "NOT_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = causeRemoved
      ? `Original cause removed, but symptom persists (SLI ${overallSli.sli_percentage}% < ${objective}%).`
      : `Post-action SLI (${overallSli.sli_percentage}%) remains below SLO objective (${objective}%).`;
  } else if (!latencyRecovered) {
    decision = causeRemoved ? "CAUSE_REMOVED_SYMPTOM_PERSISTS" : "NOT_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = `Availability recovered (${overallSli.sli_percentage}%), but post-action latency p95 (${latStats.p95_ms ?? "NO_DATA"}ms) exceeds ${latencyObj}ms objective.`;
  } else if (!causeRemoved) {
    decision = "PARTIALLY_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = "Symptom temporarily resolved, but underlying cause was not removed.";
  }

  const checks = [
    { name: "R5 execution successful", status: "PASS" },
    { name: "Fresh telemetry available", status: "PASS" },
    { name: "Original failure mechanism stopped", status: causeRemoved ? "PASS" : "FAIL" },
    { name: "User-facing error rate recovered", status: overallRecovered && tailRecovered ? "PASS" : "FAIL" },
    ...(latencyObj !== null
      ? [{ name: `Latency objective satisfied (<= ${latencyObj}ms)`, status: latencyRecovered ? "PASS" : "FAIL" }]
      : []),
    { name: "SLO conditions satisfied", status: verified ? "PASS" : "FAIL" },
  ];

  return {
    decision,
    outcome: verified ? "recovery_verified" : "not_recovered",
    cause_removed: causeRemoved,
    symptom_resolved: symptomResolved,
    bouncing,
    sli_before: sliBefore,
    sli_after: overallSli.sli_percentage,
    error_rate_after: overallSli.error_rate_percentage,
    tail_sli: tailSli.sli_percentage,
    p50_after_ms: latStats.p50_ms,
    p95_after_ms: latStats.p95_ms,
    p99_after_ms: latStats.p99_ms,
    latency_objective_ms: latencyObj,
    latency_recovered: latencyRecovered,
    hold_period: holdPeriodSeconds,
    next_status: nextStatus,
    reason,
    checks,
  };
}

/**
 * Resolve scenario_id robustly for an incident:
 * 1) explicit attributed_cause.scenario_id or title tag via inferScenarioFromIncident
 * 2) seeded/demo request_observations matching the incident's service_id
 * 3) fallback to 'LIVE'
 */
export async function resolveScenarioForIncident(incident) {
  const explicit = inferScenarioFromIncident(incident);
  if (explicit) return explicit;

  if (!incident?.service_id) return "LIVE";

  const rows = await sql.query(
    `SELECT scenario_id, COUNT(*)::int AS cnt
     FROM request_observations
     WHERE service_id = $1
     GROUP BY scenario_id`,
    [incident.service_id]
  );
  const available = new Set(rows.map((r) => r.scenario_id));

  const looksLikeDemo = /demo/i.test(`${incident.title || ""} ${incident.summary || ""}`);
  if (looksLikeDemo && available.has("DEMO")) return "DEMO";

  const blastScenario = incident?.blast_radius?.scenario_id;
  if (blastScenario && available.has(blastScenario)) return blastScenario;

  if (available.has("LIVE")) return "LIVE";
  if (available.has("DEMO")) return "DEMO";
  if (rows.length > 0) return rows[0].scenario_id;

  return "LIVE";
}

/**
 * Clearly labelled simulated post-action telemetry generator for end-to-end R6 demos.
 * Inserts fresh post-execution request_observations strictly after the R5 action_executed timestamp.
 */
export async function generateSimulatedPostActionTelemetry(
  incidentId,
  { health = "healthy", count = 50, scenarioId: explicitScenarioId = null } = {}
) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const execRows = await sql.query(
    `SELECT id, created_at FROM history_events
     WHERE incident_id = $1 AND event_type = 'action_executed'
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (execRows.length === 0 && incident.status !== "VERIFYING") {
    return {
      error: "Execute an R5 cluster action (moving incident to VERIFYING) before generating simulated post-action telemetry.",
      code: "SIMULATION_REQUIRES_EXECUTED_ACTION",
      status: 409,
    };
  }

  const normalizedHealth = ["healthy", "degraded", "bouncing"].includes(String(health).toLowerCase())
    ? String(health).toLowerCase()
    : "healthy";
  const sampleCount = Math.min(Math.max(Number(count) || 50, 10), 200);
  const scenarioId = explicitScenarioId || (await resolveScenarioForIncident(incident));

  const actionExecutedAt = execRows[0]?.created_at || incident.detected_at || new Date();
  const baseMs = Math.max(Date.now(), new Date(actionExecutedAt).getTime() + 1000);
  const route =
    incident.blast_radius?.affected_routes?.[0]?.route ||
    `/v1/${String(incident.service_name || "service").replace(/-service$|-api$/, "")}/health`;
  const tag = Date.now();

  const requestIds = [];
  const outcomes = [];
  const latencies = [];
  const timestamps = [];

  for (let i = 0; i < sampleCount; i++) {
    requestIds.push(`SIM-POST-${incident.incident_code || incidentId.slice(0, 8)}-${tag}-${i}`);
    let isError = false;
    if (normalizedHealth === "degraded") {
      isError = i % 7 === 0; // ~14.3% failure rate, breaches 99.9% SLO
    } else if (normalizedHealth === "bouncing") {
      isError = i >= Math.floor(sampleCount * 0.6) && i % 2 === 0;
    }
    outcomes.push(isError ? "error" : "success");
    latencies.push(isError ? 420 + (i % 80) : 35 + (i % 25));
    timestamps.push(new Date(baseMs + i * 1000).toISOString());
  }

  await sql.query(
    `INSERT INTO request_observations
       (scenario_id, request_id, service_id, route, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at)
     SELECT $1, u.req_id, $2, $3, u.outcome, 1, FALSE, FALSE, u.lat, u.ts
     FROM UNNEST($4::text[], $5::text[], $6::int[], $7::timestamptz[]) AS u(req_id, outcome, lat, ts)
     ON CONFLICT (scenario_id, request_id) DO NOTHING`,
    [scenarioId, incident.service_id, route, requestIds, outcomes, latencies, timestamps]
  );

  const summary = {
    simulated: true,
    label: "SIMULATED_POST_ACTION_TELEMETRY",
    incident_id: incidentId,
    incident_code: incident.incident_code,
    service_id: incident.service_id,
    service_name: incident.service_name,
    scenario_id: scenarioId,
    health: normalizedHealth,
    inserted_count: sampleCount,
    window_start: timestamps[0],
    window_end: timestamps[timestamps.length - 1],
  };

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'simulated_telemetry_generated', 'r6-simulated-telemetry', $3, $4::jsonb)`,
    [
      incidentId,
      incident.service_id,
      `[SIMULATED] Generated ${sampleCount} ${normalizedHealth} post-action observations in scenario '${scenarioId}' for R6 demo verification.`,
      JSON.stringify(summary),
    ]
  );

  return summary;
}

export async function verifyIncidentRecovery(
  incidentId,
  { causeRemoved = true, simulateTelemetry = null, latencyObjectiveMs = null } = {}
) {
  return withOtelSpan("r6.verifyIncidentRecovery", { "incident.id": incidentId }, async () => {
    const incident = await getIncidentById(incidentId);
    if (!incident) return null;

  if (incident.status !== "VERIFYING") {
    return {
      error: `Incident status is '${incident.status}'; R6 verification requires status 'VERIFYING'.`,
      code: "INVALID_VERIFICATION_STATUS",
      status: 409,
    };
  }

  const configRow = await getActiveSloConfig(incident.service_id);
  const config = configRow || {
    objective: 99.9,
    window_days: 30,
    exclusions: [],
    is_default_fallback: true,
  };

  const execRows = await sql.query(
    `SELECT id, actor, created_at, metadata FROM history_events
     WHERE incident_id = $1 AND event_type = 'action_executed'
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (execRows.length === 0) {
    return {
      error: "No completed R5 CLUSTER_ACTION execution found for incident (WORKFLOW_ACTION is not eligible for R6).",
      code: "NO_CLUSTER_EXECUTION",
      status: 409,
    };
  }

  const scenarioId = await resolveScenarioForIncident(incident);
  let simInfo = null;
  if (simulateTelemetry) {
    const simHealth = typeof simulateTelemetry === "string" ? simulateTelemetry : "healthy";
    simInfo = await generateSimulatedPostActionTelemetry(incidentId, {
      health: simHealth,
      scenarioId,
    });
  }

  const actionExecutedAt = execRows[0].created_at;
  const prevAttempts = await sql.query(
    `SELECT COUNT(*)::int AS cnt FROM history_events
     WHERE incident_id = $1
       AND event_type IN ('recovery_verified', 'verification_failed')
       AND COALESCE(metadata->>'decision', '') <> 'INSUFFICIENT_DATA'`,
    [incidentId]
  );
  const completedAttempts = prevAttempts[0]?.cnt || 0;
  const attemptNumber = completedAttempts + 1;

  const postObs = await sql.query(
    `SELECT * FROM request_observations
     WHERE service_id = $1 AND scenario_id = $2 AND observed_at >= $3
     ORDER BY observed_at ASC`,
    [incident.service_id, scenarioId, actionExecutedAt]
  );

  // R6/R8 compatibility: if no request_observations exist post-action, check R7/R8 metric_series counters after actionExecutedAt
  const latencyObj =
    latencyObjectiveMs !== null && Number.isFinite(Number(latencyObjectiveMs))
      ? Number(latencyObjectiveMs)
      : null;

  let r8FallbackEval = null;
  if (postObs.length === 0 && configRow) {
    const r8Res = await evaluateAdvancedSlo({
      serviceId: incident.service_id,
      scenarioId,
      from: new Date(actionExecutedAt).toISOString(),
      to: new Date().toISOString(),
      ...(latencyObj !== null ? { latencyObjectiveMs: latencyObj } : {}),
      persist: false,
    }).catch(() => null);
    if (r8Res && r8Res.overview?.total_requests > 0 && r8Res.overview?.source === "r7_metric_series_1m") {
      r8FallbackEval = r8Res;
    }
  }

  let result;
  if (postObs.length === 0 && r8FallbackEval) {
    const totalReq = r8FallbackEval.overview.total_requests;
    const metricSli = r8FallbackEval.overview.overall_sli;
    const availMeetsSlo = metricSli !== null && metricSli >= Number(config.objective);
    const latSlo = r8FallbackEval.latency_slo || {};
    const latencyRecovered =
      latencyObj === null ? true : Boolean(latSlo.meets_slo === true);
    const meetsSlo = availMeetsSlo && latencyRecovered;
    const verified = Boolean(causeRemoved && meetsSlo);
    result = {
      decision: verified ? "RECOVERED" : causeRemoved ? "CAUSE_REMOVED_SYMPTOM_PERSISTS" : "NOT_RECOVERED",
      outcome: verified ? "recovery_verified" : "not_recovered",
      cause_removed: causeRemoved,
      symptom_resolved: meetsSlo,
      bouncing: false,
      sli_before: null,
      sli_after: metricSli,
      error_rate_after: r8FallbackEval.overview.error_rate_percentage,
      tail_sli: metricSli,
      p50_after_ms: latSlo.p50_ms ?? null,
      p95_after_ms: latSlo.p95_ms ?? null,
      p99_after_ms: latSlo.p99_ms ?? null,
      latency_objective_ms: latencyObj,
      latency_recovered: latencyRecovered,
      hold_period: R6_CONFIG.hold_period,
      next_status: verified ? "VERIFYING" : attemptNumber >= R6_CONFIG.max_verification_attempts ? "ESCALATED" : "PLANNING",
      reason: verified
        ? latencyObj !== null
          ? `SLO availability (${metricSli}%) and latency (p95=${latSlo.p95_ms}ms <= ${latencyObj}ms) met across ${totalReq} R7/R8 requests.`
          : `SLO objective met across ${totalReq} R7/R8 post-action telemetry requests.`
        : !latencyRecovered
        ? `R7/R8 availability recovered (${metricSli}%), but latency p95 (${latSlo.p95_ms ?? "NO_DATA"}ms) exceeds ${latencyObj}ms objective.`
        : `R7/R8 post-action SLI (${metricSli}%) remains below SLO objective (${config.objective}%).`,
      checks: [
        { name: "R5 execution successful", status: "PASS" },
        { name: "Fresh telemetry available", status: "PASS" },
        { name: "Original failure mechanism stopped", status: causeRemoved ? "PASS" : "FAIL" },
        { name: "User-facing error rate recovered", status: availMeetsSlo ? "PASS" : "FAIL" },
        ...(latencyObj !== null
          ? [{ name: `Latency objective satisfied (<= ${latencyObj}ms)`, status: latencyRecovered ? "PASS" : "FAIL" }]
          : []),
        { name: "SLO conditions satisfied", status: verified ? "PASS" : "FAIL" },
      ],
      telemetry_source: "r8_metric_series_1m",
    };
  } else {
    result = evaluatePostActionRecovery({
      postActionObservations: postObs,
      exclusions: config.exclusions,
      scenarioId,
      objective: Number(config.objective),
      windowDays: Number(config.window_days),
      latencyObjectiveMs: latencyObj,
      causeRemoved,
      attemptNumber,
    });
  }

  const isInsufficient = result.decision === "INSUFFICIENT_DATA";
  const verificationId = crypto.randomUUID();
  const record = {
    id: verificationId,
    incident_id: incidentId,
    execution_id: execRows[0].id,
    scenario_id: scenarioId,
    attempt_number: isInsufficient ? null : attemptNumber,
    attempt_consumed: !isInsufficient,
    slo_objective: Number(config.objective),
    simulated_telemetry_used: Boolean(simInfo),
    ...(simInfo ? { simulated_telemetry: simInfo } : {}),
    ...result,
    verified_at: new Date().toISOString(),
  };

  if (!isInsufficient) {
    await sql.query(`UPDATE incidents SET status = $1 WHERE id = $2`, [result.next_status, incidentId]);
  }

  const eventType = isInsufficient
    ? "verification_insufficient_data"
    : result.outcome === "recovery_verified"
    ? "recovery_verified"
    : "verification_failed";

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, $3, 'r6-verification-engine', $4, $5::jsonb)`,
    [
      incidentId,
      incident.service_id,
      eventType,
      result.reason,
      JSON.stringify(record),
    ]
  );

  return record;
  });
}

export async function getVerificationState(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const resolvedScenario = await resolveScenarioForIncident(incident);

  const execRows = await sql.query(
    `SELECT id, actor, summary, metadata, created_at FROM history_events
     WHERE incident_id = $1 AND event_type IN ('action_executed', 'human_review_required')
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );

  const verRows = await sql.query(
    `SELECT id, event_type, summary, metadata, created_at FROM history_events
     WHERE incident_id = $1 AND event_type IN ('recovery_verified', 'verification_failed', 'verification_insufficient_data')
     ORDER BY created_at DESC`,
    [incidentId]
  );

  const closureRows = await sql.query(
    `SELECT id, actor, summary, metadata, created_at FROM history_events
     WHERE incident_id = $1 AND event_type = 'incident_resolved'
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );

  const latestExec = execRows[0] || null;
  const latestVer = verRows[0]?.metadata || null;
  const hasVerifiedRecovery = verRows.some((r) => r.event_type === "recovery_verified");
  const attemptsConsumed = verRows.filter(
    (r) =>
      (r.event_type === "recovery_verified" || r.event_type === "verification_failed") &&
      r.metadata?.decision !== "INSUFFICIENT_DATA"
  ).length;

  return {
    incident,
    resolved_scenario: resolvedScenario,
    execution_summary: latestExec,
    r6_eligible: incident.status === "VERIFYING" && latestExec?.metadata?.action !== undefined,
    latest_verification: latestVer,
    attempts_consumed: attemptsConsumed,
    max_attempts: R6_CONFIG.max_verification_attempts,
    verification_history: verRows.map((r) => ({ id: r.id, event_type: r.event_type, created_at: r.created_at, ...r.metadata })),
    closure_record: closureRows[0]?.metadata || null,
    closure_eligible: incident.status === "VERIFYING" && hasVerifiedRecovery,
  };
}
