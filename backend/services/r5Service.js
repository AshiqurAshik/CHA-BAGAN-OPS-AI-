import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import {
  getSimulatedClusterState,
  resolveTargetForService,
} from "../adapters/simulatedClusterAdapter.js";
import { getActiveOtelContext } from "../config/otel.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { captureTelemetrySnapshot } from "./sharedTelemetryService.js";
import {
  findIdempotencyRecord,
  hashRequestBody,
  saveIdempotencyRecord,
} from "./idempotencyService.js";
import { checkExecutionSafetyGuards } from "./safetyGuardService.js";
import { ALLOWLISTED_ACTIONS, processOutboxJob } from "../workers/executionWorker.js";

const AUTHORIZED_ACTORS = new Set(["human", "sre-operator", "demo-operator", "auto-agent"]);
const inflightKeys = new Map();

function defaultSafeValueForResource(resource) {
  if (!resource) return undefined;
  if (resource.safe_default !== undefined) return resource.safe_default;
  if (resource.kind === "DestinationRule") return 200;
  if (resource.kind === "VirtualService") return "10s";
  if (resource.kind === "Deployment") return 6;
  return resource.value;
}

export async function executeApprovedAction(incidentId, body) {
  const key = body?.idempotency_key;
  if (typeof key === "string" && inflightKeys.has(key)) {
    await inflightKeys.get(key).catch(() => {});
  }
  const run = executeApprovedActionInternal(incidentId, body);
  if (typeof key === "string" && key.length > 0) {
    inflightKeys.set(key, run);
  }
  try {
    return await run;
  } finally {
    if (typeof key === "string") inflightKeys.delete(key);
  }
}

async function executeApprovedActionInternal(incidentId, body) {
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

  const isWorkflowAction = body.action === "escalate_to_human";
  const clusterKeys = Object.keys(getSimulatedClusterState());

  // Step 2b: Exact simulated target & action resolution for CLUSTER_ACTION (no substitution allowed)
  if (!isWorkflowAction && !ALLOWLISTED_ACTIONS.has(body.action)) {
    return {
      httpStatus: 400,
      body: {
        error: "UNSUPPORTED_ACTION",
        message: `Action '${body.action}' is not in the R5 cluster action allowlist (${[...ALLOWLISTED_ACTIONS].join(", ")}).`,
      },
    };
  }

  const planRecommended = plan.actions?.recommended || null;
  if (!isWorkflowAction && planRecommended?.action_type === "CLUSTER_ACTION" && planRecommended?.target && !resolveTargetForService(planRecommended.target)) {
    return {
      httpStatus: 404,
      body: {
        error: "UNKNOWN_TARGET",
        message: `Unknown target '${planRecommended.target}' on recovery plan '${plan.id}'. Valid simulated cluster targets: ${clusterKeys.join(", ")} (no substitution allowed).`,
      },
    };
  }

  const exactResource = !isWorkflowAction ? resolveTargetForService(body.target) : null;
  if (!isWorkflowAction && !exactResource) {
    return {
      httpStatus: 404,
      body: {
        error: "UNKNOWN_TARGET",
        message: `Unknown target '${body.target}'. Valid simulated cluster targets: ${clusterKeys.join(", ")} (no substitution allowed).`,
      },
    };
  }
  const resolvedTarget = exactResource?.target || body.target;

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
        message: `Execution refused (APPROVAL_REQUIRED): R4 recovery plan '${plan.id}' has approval_state '${plan.approval_state}' and must be 'APPROVED' before execution.`,
        detail: { required_role: "sre-operator", current_approval_state: plan.approval_state, state_preserved: true },
      },
    };
  }

  // Handle non-executable workflow outcomes (e.g. Escalate to Human) without calling cluster target resolver
  if (isWorkflowAction) {
    const existingWf = await sql.query(
      `SELECT id, metadata, created_at FROM history_events
       WHERE incident_id = $1 AND event_type = 'human_review_required' AND metadata->>'plan_id' = $2
       ORDER BY created_at ASC LIMIT 1`,
      [incidentId, body.plan_id]
    );
    if (existingWf.length > 0) {
      return {
        httpStatus: 200,
        body: {
          success: true,
          replayed: true,
          action_type: "WORKFLOW_ACTION",
          status: "HUMAN_REVIEW_REQUIRED",
          incident_status: incident.status === "AWAITING_APPROVAL" ? "ESCALATED" : incident.status,
          message: "Human escalation already recorded for this plan; no duplicate event created.",
          reason: plan.actions?.recommended?.reason || "Human review required.",
          data: existingWf[0].metadata,
        },
      };
    }

    const workflowRecord = {
      id: crypto.randomUUID(),
      plan_id: body.plan_id,
      action_id: body.action_id,
      incident_id: incidentId,
      actor: body.actor,
      action_type: "WORKFLOW_ACTION",
      status: "HUMAN_REVIEW_REQUIRED",
      idempotency_key: body.idempotency_key,
      created_at: new Date().toISOString(),
    };
    await saveIdempotencyRecord({
      incidentId,
      serviceId: incident.service_id,
      idempotencyKey: body.idempotency_key,
      actionId: body.action_id,
      requestHash: reqHash,
      executionRecord: workflowRecord,
    });
    await sql.query(`UPDATE incidents SET status = 'ESCALATED' WHERE id = $1`, [incidentId]);
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'human_review_required', $3, $4, $5::jsonb)`,
      [
        incidentId,
        incident.service_id,
        body.actor,
        "Workflow outcome 'Escalate to Human' recorded; human review required (no cluster mutation).",
        JSON.stringify({
          plan_id: body.plan_id,
          action_type: "WORKFLOW_ACTION",
          status: "HUMAN_REVIEW_REQUIRED",
          required_role: "sre-operator",
          idempotency_key: body.idempotency_key,
        }),
      ]
    );
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'incident_escalated', $3, $4, $5::jsonb)`,
      [
        incidentId,
        incident.service_id,
        body.actor,
        plan.actions?.recommended?.reason || "Incident escalated to human operator.",
        JSON.stringify({ plan_id: body.plan_id, action_type: "WORKFLOW_ACTION" }),
      ]
    );
    return {
      httpStatus: 200,
      body: {
        success: true,
        action_type: "WORKFLOW_ACTION",
        status: "HUMAN_REVIEW_REQUIRED",
        incident_status: "ESCALATED",
        message: "Escalate to Human is a workflow outcome; incident moved to ESCALATED with no cluster mutation.",
        reason: plan.actions?.recommended?.reason || "Human review required.",
        data: workflowRecord,
      },
    };
  }

  // State precondition check (runs after idempotency so replays still succeed after VERIFYING/RESOLVED)
  if (
    incident.status === "RESOLVED" ||
    incident.status === "ESCALATED" ||
    incident.status === "VERIFYING" ||
    incident.status === "EXECUTING"
  ) {
    return {
      httpStatus: 409,
      body: {
        error: "INVALID_TRANSITION",
        message: `Invalid lifecycle transition (INVALID_TRANSITION): cannot execute cluster action while incident is in '${incident.status}' status. Incident must be in a pre-execution status to transition EXECUTING -> VERIFYING.`,
        detail: { current_status: incident.status },
      },
    };
  }

  // Step 5: Safety guards
  const lookupNames = [...new Set([resolvedTarget, incident.service_name].filter(Boolean))];
  const revRows = await sql.query(
    `SELECT * FROM config_revisions WHERE object_name = ANY($1::text[]) ORDER BY committed_at DESC LIMIT 1`,
    [lookupNames]
  );
  const execCountRows = await sql.query(
    `SELECT COUNT(*)::int AS cnt FROM history_events WHERE incident_id = $1 AND event_type = 'action_executed'`,
    [incidentId]
  );
  const guard = checkExecutionSafetyGuards({
    recentRevision: revRows[0] || null,
    executedCountForIncident: execCountRows[0]?.cnt || 0,
  });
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
    action_type: "CLUSTER_ACTION",
    target: resolvedTarget,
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

  const scenarioId = inferScenarioFromIncident(incident) || "LIVE";
  const telemetryBefore = await captureTelemetrySnapshot({
    serviceId: incident.service_id,
    serviceName: incident.service_name,
    scenarioId,
  }).catch(() => null);
  const otelCtx = getActiveOtelContext();

  const cluster = getSimulatedClusterState();
  const workerResult = await processOutboxJob({
    execution_id: executionId,
    incident_id: incidentId,
    service_id: incident.service_id,
    service_name: incident.service_name,
    scenario_id: scenarioId,
    action: body.action,
    target: resolvedTarget,
    new_value: body.new_value ?? defaultSafeValueForResource(exactResource),
    previous_value: cluster[resolvedTarget].value,
    actor: body.actor,
    idempotency_key: body.idempotency_key,
    telemetry_before: telemetryBefore,
    trace_id: otelCtx?.traceId || null,
  });

  executionRecord.status = workerResult.status;
  executionRecord.outcome = workerResult;

  if (workerResult.status === "failed") {
    return {
      httpStatus: 500,
      body: {
        error: workerResult.error || "EXECUTION_FAILED",
        message: workerResult.message || "Execution failed in worker; incident was escalated or restored.",
        detail: workerResult,
      },
    };
  }

  return { httpStatus: 202, body: { success: true, data: executionRecord } };
}

export async function listIncidentActions(incidentId) {
  return sql.query(
    `SELECT id, event_type, actor, summary, metadata, created_at
     FROM history_events
     WHERE incident_id = $1 AND event_type IN ('action_executed', 'action_replayed', 'action_refused', 'human_review_required', 'incident_escalated')
     ORDER BY created_at DESC`,
    [incidentId]
  );
}
