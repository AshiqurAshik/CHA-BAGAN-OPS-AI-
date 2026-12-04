import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { R6_CONFIG } from "../config/r6.config.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { calculateSliAndBudget, classifyObservations, getActiveSloConfig } from "./sloService.js";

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
      next_status: attemptNumber >= maxAttempts ? "ESCALATED" : "VERIFYING",
      reason: "No post-action telemetry available after execution timestamp.",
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

  const symptomResolved = Boolean(overallRecovered && tailRecovered);
  const verified = Boolean(causeRemoved && symptomResolved);

  const improved =
    sliBefore !== null &&
    overallSli.sli_percentage !== null &&
    overallSli.sli_percentage > sliBefore;

  let decision = "RECOVERED";
  let nextStatus = "VERIFYING";
  let reason = "SLO objective met throughout the hold period.";

  if (bouncing) {
    decision = "PARTIALLY_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = `Bouncing recovery: SLI recovered initially but dropped to ${tailSli.sli_percentage}% before hold period (${holdPeriodSeconds}s) ended.`;
  } else if (!symptomResolved) {
    decision = causeRemoved ? "CAUSE_REMOVED_SYMPTOM_PERSISTS" : "NOT_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = causeRemoved
      ? `Original cause removed, but symptom persists (SLI ${overallSli.sli_percentage}% < ${objective}%).`
      : `Post-action SLI (${overallSli.sli_percentage}%) remains below SLO objective (${objective}%).`;
  } else if (!causeRemoved) {
    decision = "PARTIALLY_RECOVERED";
    nextStatus = attemptNumber >= maxAttempts ? "ESCALATED" : "PLANNING";
    reason = "Symptom temporarily resolved, but underlying cause was not removed.";
  }

  const checks = [
    { name: "R5 execution successful", status: "PASS" },
    { name: "Fresh telemetry available", status: "PASS" },
    { name: "Original failure mechanism stopped", status: causeRemoved ? "PASS" : "FAIL" },
    { name: "User-facing error rate recovered", status: symptomResolved ? "PASS" : "FAIL" },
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
    hold_period: holdPeriodSeconds,
    next_status: nextStatus,
    reason,
    checks,
  };
}

export async function verifyIncidentRecovery(incidentId, { causeRemoved = true } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  if (incident.status !== "VERIFYING") {
    return {
      error: `Incident status is '${incident.status}'; R6 verification requires status 'VERIFYING'.`,
      status: 409,
    };
  }

  const scenarioId = inferScenarioFromIncident(incident);
  const config = await getActiveSloConfig(incident.service_id);
  if (!config) {
    return { error: "Active SLO config not found", status: 404 };
  }

  const execRows = await sql.query(
    `SELECT id, actor, created_at, metadata FROM history_events
     WHERE incident_id = $1 AND event_type = 'action_executed'
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (execRows.length === 0) {
    return {
      error: "No completed R5 CLUSTER_ACTION execution found for incident (WORKFLOW_ACTION is not eligible for R6).",
      status: 409,
    };
  }

  const actionExecutedAt = execRows[0].created_at;
  const prevAttempts = await sql.query(
    `SELECT COUNT(*)::int AS cnt FROM history_events
     WHERE incident_id = $1 AND event_type IN ('recovery_verified', 'verification_failed')`,
    [incidentId]
  );
  const attemptNumber = (prevAttempts[0]?.cnt || 0) + 1;

  const postObs = scenarioId
    ? await sql.query(
        `SELECT * FROM request_observations
         WHERE service_id = $1 AND scenario_id = $2 AND observed_at >= $3
         ORDER BY observed_at ASC`,
        [incident.service_id, scenarioId, actionExecutedAt]
      )
    : await sql.query(
        `SELECT * FROM request_observations
         WHERE service_id = $1 AND scenario_id = 'LIVE' AND observed_at >= $2
         ORDER BY observed_at ASC`,
        [incident.service_id, actionExecutedAt]
      );

  const result = evaluatePostActionRecovery({
    postActionObservations: postObs,
    exclusions: config.exclusions,
    scenarioId,
    objective: Number(config.objective),
    windowDays: Number(config.window_days),
    causeRemoved,
    attemptNumber,
  });

  const verificationId = crypto.randomUUID();
  const record = {
    id: verificationId,
    incident_id: incidentId,
    execution_id: execRows[0].id,
    attempt_number: attemptNumber,
    slo_objective: Number(config.objective),
    ...result,
    verified_at: new Date().toISOString(),
  };

  await sql.query(`UPDATE incidents SET status = $1 WHERE id = $2`, [result.next_status, incidentId]);
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, $3, 'r6-verification-engine', $4, $5::jsonb)`,
    [
      incidentId,
      incident.service_id,
      result.outcome === "recovery_verified" ? "recovery_verified" : "verification_failed",
      result.reason,
      JSON.stringify(record),
    ]
  );

  return record;
}

export async function getVerificationState(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const execRows = await sql.query(
    `SELECT id, actor, summary, metadata, created_at FROM history_events
     WHERE incident_id = $1 AND event_type IN ('action_executed', 'human_review_required')
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );

  const verRows = await sql.query(
    `SELECT id, event_type, summary, metadata, created_at FROM history_events
     WHERE incident_id = $1 AND event_type IN ('recovery_verified', 'verification_failed')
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

  return {
    incident,
    execution_summary: latestExec,
    r6_eligible: incident.status === "VERIFYING" && latestExec?.metadata?.action !== undefined,
    latest_verification: latestVer,
    verification_history: verRows.map((r) => ({ id: r.id, event_type: r.event_type, created_at: r.created_at, ...r.metadata })),
    closure_record: closureRows[0]?.metadata || null,
    closure_eligible: incident.status === "VERIFYING" && hasVerifiedRecovery,
  };
}
