import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { getSimulatedClusterState } from "../adapters/simulatedClusterAdapter.js";
import { getIncidentById } from "./r2EvidenceService.js";
import {
  findIdempotencyRecord,
  hashRequestBody,
  saveIdempotencyRecord,
} from "./idempotencyService.js";
import { checkExecutionSafetyGuards } from "./safetyGuardService.js";
import { processOutboxJob } from "../workers/executionWorker.js";

const AUTHORIZED_ACTORS = new Set(["human", "sre-operator", "auto-agent"]);

export async function executeApprovedAction(incidentId, body) {
  // Step 1: Field presence & type
  const required = ["plan_id", "action_id", "action", "target", "actor", "idempotency_key"];
  for (const field of required) {
    if (!body?.[field] || typeof body[field] !== "string") {
      return {
        httpStatus: 400,
        body: { error: "INVALID_INPUT", message: `Missing or invalid field: ${field}` },
      };
    }
  }

  // Step 2: Identifier resolution
  const incident = await getIncidentById(incidentId);
  if (!incident) {
    return { httpStatus: 404, body: { error: "INCIDENT_NOT_FOUND", message: "Incident not found" } };
  }

  const planRows = await sql.query(
    `SELECT * FROM remediation_plans WHERE id = $1 AND incident_id = $2 LIMIT 1`,
    [body.plan_id, incidentId]
  );
  const plan = planRows[0];
  if (!plan) {
    return { httpStatus: 404, body: { error: "PLAN_NOT_FOUND", message: "Recovery plan not found" } };
  }

  const cluster = getSimulatedClusterState();
  if (!cluster[body.target]) {
    return {
      httpStatus: 404,
      body: { error: "UNKNOWN_TARGET", message: `Unknown target '${body.target}' (no substitution allowed)` },
    };
  }

  // Step 3: Idempotency check
  const reqHash = hashRequestBody(body);
  const existingIdem = await findIdempotencyRecord(body.idempotency_key);
  if (existingIdem) {
    if (existingIdem.metadata.request_hash !== reqHash) {
      return {
        httpStatus: 409,
        body: { error: "IDEMPOTENCY_KEY_CONFLICT", message: "Idempotency key reused with different request body" },
      };
    }
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'action_replayed', $3, $4, $5::jsonb)`,
      [
        incidentId,
        incident.service_id,
        body.actor,
        `Replayed action for idempotency_key ${body.idempotency_key}`,
        JSON.stringify({ idempotency_key: body.idempotency_key, execution_id: existingIdem.metadata.original_outcome.id }),
      ]
    );
    return { httpStatus: 200, body: { success: true, replayed: true, data: existingIdem.metadata.original_outcome } };
  }

  // Step 4: Authorization & R4 approval
  if (!AUTHORIZED_ACTORS.has(body.actor)) {
    return { httpStatus: 403, body: { error: "UNAUTHORIZED_ACTOR", message: `Actor '${body.actor}' is not authorized` } };
  }
  if (plan.approval_state !== "APPROVED") {
    return {
      httpStatus: 409,
      body: {
        error: "APPROVAL_REQUIRED",
        message: "Execution refused: R4 recovery plan is not approved.",
        detail: { required_role: "sre-operator", current_approval_state: plan.approval_state, state_preserved: true },
      },
    };
  }

  // Step 5: Safety guards
  const revRows = await sql.query(
    `SELECT * FROM config_revisions WHERE object_name = $1 ORDER BY committed_at DESC LIMIT 1`,
    [body.target]
  );
  const guard = checkExecutionSafetyGuards({ recentRevision: revRows[0] || null });
  if (!guard.allowed) {
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'action_refused', $3, $4, $5::jsonb)`,
      [incidentId, incident.service_id, body.actor, guard.message, JSON.stringify(guard)]
    );
    return { httpStatus: 409, body: { error: guard.error, message: guard.message, detail: guard.detail || null } };
  }

  // Enqueue & process via worker
  const executionId = crypto.randomUUID();
  const executionRecord = {
    id: executionId,
    action_id: body.action_id,
    incident_id: incidentId,
    actor: body.actor,
    status: "queued",
    idempotency_key: body.idempotency_key,
    created_at: new Date().toISOString(),
  };

  await saveIdempotencyRecord({
    incidentId,
    serviceId: incident.service_id,
    idempotencyKey: body.idempotency_key,
    actionId: body.action_id,
    requestHash: reqHash,
    executionRecord,
  });

  const workerResult = await processOutboxJob({
    execution_id: executionId,
    incident_id: incidentId,
    service_id: incident.service_id,
    action: body.action,
    target: body.target,
    new_value: body.new_value ?? 200,
    previous_value: cluster[body.target].value,
    actor: body.actor,
    idempotency_key: body.idempotency_key,
  });

  executionRecord.status = workerResult.status;
  executionRecord.outcome = workerResult;

  return { httpStatus: 202, body: { success: true, data: executionRecord } };
}

export async function listIncidentActions(incidentId) {
  return sql.query(
    `SELECT id, event_type, actor, summary, metadata, created_at
     FROM history_events
     WHERE incident_id = $1 AND event_type IN ('action_executed', 'action_replayed', 'action_refused', 'incident_escalated')
     ORDER BY created_at DESC`,
    [incidentId]
  );
}
