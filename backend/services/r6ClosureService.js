import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { R6_CONFIG } from "../config/r6.config.js";
import { getIncidentById } from "./r2EvidenceService.js";
import { resolveScenarioForIncident } from "./r6VerificationService.js";
import { evaluateServiceSlo } from "./sloService.js";

async function recordClosureRefusal(incidentId, serviceId, actor, reason) {
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'closure_refused', $3, $4, $5::jsonb)`,
    [incidentId, serviceId, actor || "unknown", reason, JSON.stringify({ refused: true, reason })]
  );
}

export async function closeIncident(incidentId, { rationale, actor = "sre-operator", role = "sre-operator" } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  if (!R6_CONFIG.human_roles_allowed_to_close.includes(role)) {
    const msg = `Unauthorized role '${role}' cannot close incident.`;
    await recordClosureRefusal(incidentId, incident.service_id, actor, msg);
    return { status: 403, error: "UNAUTHORIZED_CLOSURE_ROLE", message: msg };
  }

  if (incident.status !== "VERIFYING") {
    const msg = `Cannot close incident: current status is '${incident.status}', expected 'VERIFYING'.`;
    await recordClosureRefusal(incidentId, incident.service_id, actor, msg);
    return { status: 409, error: "INVALID_CLOSURE_STATUS", message: msg };
  }

  const verRows = await sql.query(
    `SELECT id, metadata FROM history_events
     WHERE incident_id = $1 AND event_type = 'recovery_verified'
     ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (verRows.length === 0) {
    const msg = "A verification must be recorded first.";
    await recordClosureRefusal(incidentId, incident.service_id, actor, msg);
    return { status: 409, error: "VERIFICATION_REQUIRED", message: msg };
  }

  if (!rationale || !String(rationale).trim()) {
    return { status: 400, error: "RATIONALE_REQUIRED", message: "Closure rationale is required." };
  }

  const scenarioId = await resolveScenarioForIncident(incident);
  const sloEval = await evaluateServiceSlo({ serviceId: incident.service_id, scenarioId, persist: false });
  const consumed = sloEval?.sli?.error_budget?.consumed_failures ?? incident.error_budget_consumed ?? 0;
  const remaining = sloEval?.sli?.error_budget?.remaining_failures ?? incident.error_budget_remaining ?? 0;

  const closureRecord = {
    id: crypto.randomUUID(),
    incident_id: incidentId,
    verification_id: verRows[0].metadata?.id || verRows[0].id,
    recovery_summary: verRows[0].metadata?.reason || "Recovery verified.",
    error_budget_consumed: consumed,
    error_budget_remaining: remaining,
    closed_by: actor,
    closed_at: new Date().toISOString(),
    rationale: String(rationale).trim(),
  };

  await sql.query(
    `UPDATE incidents
     SET status = 'RESOLVED',
         resolved_at = NOW(),
         error_budget_consumed = $1,
         error_budget_remaining = $2
     WHERE id = $3`,
    [consumed, remaining, incidentId]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'incident_resolved', $3, $4, $5::jsonb)`,
    [incidentId, incident.service_id, actor, `Incident closed: ${closureRecord.rationale}`, JSON.stringify(closureRecord)]
  );

  return { status: 200, data: closureRecord };
}

export async function resumeEscalatedIncident(incidentId, { actor = "sre-operator", role = "sre-operator", reason = "Resumed by operator" } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  if (!R6_CONFIG.human_roles_allowed_to_close.includes(role)) {
    return { status: 403, error: "UNAUTHORIZED_ROLE", message: `Role '${role}' cannot resume escalated incident.` };
  }
  if (incident.status !== "ESCALATED") {
    return { status: 409, error: "INVALID_STATUS", message: `Cannot resume incident in status '${incident.status}'; expected 'ESCALATED'.` };
  }

  await sql.query(`UPDATE incidents SET status = 'PLANNING' WHERE id = $1`, [incidentId]);
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'incident_resumed', $3, $4, $5::jsonb)`,
    [incidentId, incident.service_id, actor, `Escalated incident resumed to PLANNING: ${reason}`, JSON.stringify({ reason })]
  );

  return { status: 200, data: { incident_id: incidentId, status: "PLANNING", resumed_by: actor } };
}

export async function reopenIncident(incidentId, { actor = "sre-operator", role = "sre-operator", reason } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  if (!R6_CONFIG.human_roles_allowed_to_close.includes(role)) {
    return { status: 403, error: "UNAUTHORIZED_ROLE", message: `Role '${role}' cannot reopen incident.` };
  }
  if (incident.status !== "RESOLVED") {
    return { status: 409, error: "INVALID_STATUS", message: `Cannot reopen incident in status '${incident.status}'; expected 'RESOLVED'.` };
  }
  if (!reason || !String(reason).trim()) {
    return { status: 400, error: "REASON_REQUIRED", message: "Reopening reason is required." };
  }

  // Preserves original resolved_at and closure record in history_events
  await sql.query(`UPDATE incidents SET status = 'ATTRIBUTING' WHERE id = $1`, [incidentId]);
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'incident_reopened', $3, $4, $5::jsonb)`,
    [incidentId, incident.service_id, actor, `Incident reopened: ${reason}`, JSON.stringify({ reason, previous_resolved_at: incident.resolved_at })]
  );

  return { status: 200, data: { incident_id: incidentId, status: "ATTRIBUTING", reopened_by: actor } };
}
