import { sql } from "../config/neon.js";
import { resolveTargetForService } from "../adapters/simulatedClusterAdapter.js";
import { EXECUTION_CONFIG } from "../config/execution.config.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { captureTelemetrySnapshot } from "./sharedTelemetryService.js";

export const RECOVERY_LADDER = [
  { level: 1, name: "Retry with Backoff" },
  { level: 2, name: "Refresh" },
  { level: 3, name: "Circuit-Break" },
  { level: 4, name: "Fall Back" },
  { level: 5, name: "Roll Back" },
  { level: 6, name: "Quarantine" },
  { level: 7, name: "Escalate to Human" },
];

/**
 * Deterministic backend safety gates.
 * Returns { gates: [...], overall: 'PASS' | 'HOLD' | 'BLOCKED', requires_approval: boolean }
 */
export function evaluateSafetyGates({
  idempotency_class = "UNKNOWN",
  reversibility_class = "UNKNOWN",
  blast_radius_level = "UNKNOWN",
  recent_human_change = false,
  is_emergency_change = false,
  controller_owned = false,
  maintenance_window_ok = null,
}) {
  const gates = [];

  gates.push({
    gate: "Recent Human Change",
    status: recent_human_change ? "HOLD" : "PASS",
    reason: recent_human_change
      ? "Target was recently modified by a human operator; holding for approval."
      : "No recent human change detected on target.",
  });

  gates.push({
    gate: "Emergency Change",
    status: is_emergency_change ? "BLOCKED" : "PASS",
    reason: is_emergency_change
      ? "Target is an emergency change; automatic rollback is prohibited."
      : "Not an emergency change.",
  });

  gates.push({
    gate: "Controller Ownership",
    status: controller_owned ? "HOLD" : "PASS",
    reason: controller_owned
      ? "Target is managed by GitOps/controller; do not fight controller."
      : "No conflicting controller ownership detected.",
  });

  gates.push({
    gate: "Maintenance Constraints",
    status: maintenance_window_ok === true ? "PASS" : maintenance_window_ok === false ? "BLOCKED" : "UNKNOWN",
    reason:
      maintenance_window_ok === true
        ? "Within allowed maintenance window."
        : maintenance_window_ok === false
        ? "Outside allowed maintenance window."
        : "Maintenance window state unknown; cannot treat as safe.",
  });

  gates.push({
    gate: "Idempotency",
    status: idempotency_class === "IDEMPOTENT" ? "PASS" : "HOLD",
    reason:
      idempotency_class === "IDEMPOTENT"
        ? "Action is idempotent."
        : `Action is ${idempotency_class}; requires human approval.`,
  });

  gates.push({
    gate: "Reversibility",
    status: reversibility_class === "REVERSIBLE" ? "PASS" : "HOLD",
    reason:
      reversibility_class === "REVERSIBLE"
        ? "Action is fully reversible."
        : `Action is ${reversibility_class}; requires human approval.`,
  });

  gates.push({
    gate: "Blast Radius",
    status: blast_radius_level === "LOW" ? "PASS" : "HOLD",
    reason:
      blast_radius_level === "LOW"
        ? "Blast radius is LOW."
        : `Blast radius is ${blast_radius_level}; cannot proceed automatically.`,
  });

  const hasBlocked = gates.some((g) => g.status === "BLOCKED");
  const hasHoldOrUnknown = gates.some((g) => g.status === "HOLD" || g.status === "UNKNOWN");
  const overall = hasBlocked ? "BLOCKED" : hasHoldOrUnknown ? "HOLD" : "PASS";

  return {
    gates,
    overall,
    requires_approval: overall !== "PASS",
  };
}

function isCauseAttributed(incident) {
  const attr = incident?.attributed_cause;
  if (!attr || typeof attr !== "object") return { attributed: false, reason: "Incident root cause has not been attributed yet." };

  const humanAction = attr.human_review?.action;
  if (humanAction === "confirm" || humanAction === "correct") {
    return { attributed: true, reason: null };
  }
  if (humanAction === "reject") {
    return { attributed: false, reason: "Operator rejected proposed root cause; human investigation required." };
  }

  const invStatus = attr.investigation_status;
  if (invStatus === "NEEDS_REVIEW") {
    return {
      attributed: false,
      reason: attr.backend_validation?.reasons?.[0] || "R2 attribution status is NEEDS_REVIEW; human confirmation required before automated remediation.",
    };
  }

  if (
    invStatus === "ATTRIBUTED" ||
    attr.deterministic_mechanism?.mechanism ||
    attr.validated_attribution ||
    attr.type ||
    attr.detail
  ) {
    return { attributed: true, reason: null };
  }

  return { attributed: false, reason: "Root cause details are incomplete; human review required." };
}

function selectRecommendedAction(incident, { guardEscalationReason = null } = {}) {
  const mechanism = incident.attributed_cause?.deterministic_mechanism?.mechanism || null;
  const detailText = `${incident.attributed_cause?.type || ""} ${incident.attributed_cause?.detail || ""} ${incident.title || ""}`.toLowerCase();

  const candidateTarget =
    incident.attributed_cause?.validated_attribution?.candidate_change?.object_name ||
    incident.service_name;
  const exactResource =
    resolveTargetForService(candidateTarget) || resolveTargetForService(incident.service_name);

  if (guardEscalationReason) {
    return {
      ladder_level: 7,
      action_name: "Escalate to Human",
      action_type: "WORKFLOW_ACTION",
      executable: false,
      target: exactResource?.target || incident.service_name,
      target_kind: exactResource?.kind || null,
      target_field: exactResource?.field || null,
      reason: guardEscalationReason,
      idempotency_class: "IDEMPOTENT",
      reversibility_class: "REVERSIBLE",
      undo_procedure: "N/A (human escalation)",
      expected_outcome: "Operator reviews safety guard condition and performs manual remediation.",
    };
  }

  const attrCheck = isCauseAttributed(incident);
  if (!attrCheck.attributed || !exactResource) {
    return {
      ladder_level: 7,
      action_name: "Escalate to Human",
      action_type: "WORKFLOW_ACTION",
      executable: false,
      target: exactResource?.target || incident.service_name,
      target_kind: exactResource?.kind || null,
      target_field: exactResource?.field || null,
      reason: !exactResource
        ? `No simulated cluster target mapping exists for '${incident.service_name}'; human escalation required.`
        : attrCheck.reason,
      idempotency_class: "IDEMPOTENT",
      reversibility_class: "REVERSIBLE",
      undo_procedure: "N/A (human escalation)",
      expected_outcome: "Operator reviews evidence and confirms root cause before remediation.",
    };
  }

  const shouldCircuitBreak =
    mechanism === "mesh_rate_limit_shedding" ||
    /rate.?limit|429|shed|throttl|backlog|sms|push/i.test(detailText);

  if (shouldCircuitBreak) {
    return {
      ladder_level: 3,
      action_name: "Circuit-Break",
      action_type: "CLUSTER_ACTION",
      executable: true,
      target: exactResource.target,
      target_kind: exactResource.kind,
      target_field: exactResource.field,
      reason: mechanism
        ? `Mechanism '${mechanism}' indicates overload/shedding on '${exactResource.target}'; applying circuit-breaker mitigation.`
        : `Attributed cause (${incident.attributed_cause?.detail || incident.attributed_cause?.type || "overload"}) on '${incident.service_name}' mapped to '${exactResource.target}'; applying Circuit-Break.`,
      idempotency_class: "IDEMPOTENT",
      reversibility_class: "REVERSIBLE",
      undo_procedure: "Restore previous limiter/circuit-breaker settings if traffic stabilizes.",
      expected_outcome: "Prevent cascading saturation and stabilize error rate.",
    };
  }

  return {
    ladder_level: 5,
    action_name: "Roll Back",
    action_type: "CLUSTER_ACTION",
    executable: true,
    target: exactResource.target,
    target_kind: exactResource.kind,
    target_field: exactResource.field,
    reason: mechanism
      ? `Mechanism '${mechanism}' indicates a configuration/deployment regression on '${exactResource.target}'; rolling back.`
      : `Attributed cause (${incident.attributed_cause?.detail || incident.attributed_cause?.type || "regression"}) on '${incident.service_name}' mapped to '${exactResource.target}'; rolling back.`,
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    undo_procedure: "Re-apply the reverted configuration revision if needed.",
    expected_outcome: "Restore safe target configuration and reduce user-visible error rate.",
  };
}

export async function generateRecoveryPlan(incidentId, { force = false, preserveStatus = null } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const targetCandidate =
    incident.attributed_cause?.validated_attribution?.candidate_change?.object_name ||
    incident.service_name;
  const resolvedResource =
    resolveTargetForService(targetCandidate) || resolveTargetForService(incident.service_name);

  // Check config_revisions for emergency commits or very recent human changes on target/service
  const lookupNames = [...new Set([resolvedResource?.target, incident.service_name].filter(Boolean))];
  const revRows = lookupNames.length
    ? await sql.query(
        `SELECT * FROM config_revisions WHERE object_name = ANY($1::text[]) ORDER BY committed_at DESC LIMIT 1`,
        [lookupNames]
      )
    : [];
  const recentRev = revRows[0] || null;
  const emergencyRegex = new RegExp(EXECUTION_CONFIG.emergency_pattern);
  const isEmergencyChange = Boolean(
    recentRev?.is_emergency || (recentRev?.message && emergencyRegex.test(String(recentRev.message)))
  );
  const ageMinutes = recentRev?.committed_at
    ? (Date.now() - new Date(recentRev.committed_at).getTime()) / 60000
    : Infinity;
  const recentHumanChange =
    ageMinutes >= 0 && ageMinutes <= EXECUTION_CONFIG.human_recency_minutes;

  let guardEscalationReason = null;
  if (isEmergencyChange) {
    guardEscalationReason = `Safety guard requires human operator: emergency commit '${recentRev?.commit_sha || "unknown"}' on '${recentRev?.object_name}' prohibits automated remediation.`;
  } else if (recentHumanChange) {
    const remaining = Math.max(1, Math.ceil(EXECUTION_CONFIG.human_recency_minutes - ageMinutes));
    guardEscalationReason = `Safety guard requires human operator: '${recentRev?.author || "human"}' changed '${recentRev?.object_name}' ${Math.round(ageMinutes)}m ago (${remaining}m remaining in guard window).`;
  }

  const action = selectRecommendedAction(incident, { guardEscalationReason });

  const existing = await sql.query(
    `SELECT * FROM remediation_plans WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (
    !force &&
    existing.length > 0 &&
    existing[0].approval_state === "PENDING" &&
    existing[0].actions?.recommended?.action_name === action.action_name &&
    existing[0].actions?.recommended?.target === action.target
  ) {
    return existing[0];
  }

  const brLevel =
    incident.blast_radius?.severity === "SEV-1"
      ? "HIGH"
      : incident.blast_radius?.severity === "SEV-2"
      ? "MEDIUM"
      : incident.blast_radius
      ? "LOW"
      : "UNKNOWN";

  const safety = evaluateSafetyGates({
    idempotency_class: action.idempotency_class,
    reversibility_class: action.reversibility_class,
    blast_radius_level: brLevel,
    recent_human_change: recentHumanChange,
    is_emergency_change: isEmergencyChange,
    controller_owned: false,
    maintenance_window_ok: true,
  });

  const scenarioId = inferScenarioFromIncident(incident) || "LIVE";
  const telemetryContext = await captureTelemetrySnapshot({
    serviceId: incident.service_id,
    serviceName: incident.service_name,
    scenarioId,
  }).catch(() => null);

  let impactDimension = "INSUFFICIENT_DATA";
  if (telemetryContext && telemetryContext.source !== "NO_DATA") {
    const availBad = (telemetryContext.error_rate_percentage || 0) > 0.1;
    const latBad = (telemetryContext.latency_p95_ms || 0) > 250;
    impactDimension = availBad && latBad ? "BOTH" : availBad ? "AVAILABILITY" : latBad ? "LATENCY" : "HEALTHY";
  }

  const actionsPayload = {
    recommended: action,
    escalation_reason: action.action_type === "WORKFLOW_ACTION" ? action.reason : null,
    safety_gates: safety.gates,
    safety_overall: safety.overall,
    ladder: RECOVERY_LADDER,
    telemetry_context: telemetryContext
      ? { ...telemetryContext, impact_dimension: impactDimension }
      : null,
  };

  const approvalState = safety.overall === "BLOCKED" ? "REJECTED" : "PENDING";

  const inserted = await sql.query(
    `INSERT INTO remediation_plans (
       incident_id, actions, ladder_level, idempotency_class, reversibility_class,
       blast_radius, requires_approval, approval_state
     ) VALUES ($1, $2::jsonb, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING *`,
    [
      incidentId,
      JSON.stringify(actionsPayload),
      action.ladder_level,
      action.idempotency_class,
      action.reversibility_class,
      JSON.stringify({ level: brLevel, details: incident.blast_radius || null }),
      safety.requires_approval,
      approvalState,
    ]
  );

  const nextIncidentStatus = preserveStatus || (safety.requires_approval ? "AWAITING_APPROVAL" : "PLANNING");
  await sql.query(
    `UPDATE incidents SET status = $1 WHERE id = $2`,
    [nextIncidentStatus, incidentId]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'r4_plan_generated', 'r4-recovery-planner', $3, $4::jsonb)`,
    [
      incidentId,
      incident.service_id,
      `Recovery plan generated: ${action.action_name} on ${action.target} (Level ${action.ladder_level}, ${approvalState})`,
      JSON.stringify({
        ladder_level: action.ladder_level,
        action_name: action.action_name,
        action_type: action.action_type,
        target: action.target,
        approval_state: approvalState,
      }),
    ]
  );

  return inserted[0];
}

export async function getRecoveryPlan(incidentId) {
  const rows = await sql.query(
    `SELECT * FROM remediation_plans WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  return rows[0] || null;
}

export async function listRecoveryPlans(incidentId) {
  return sql.query(
    `SELECT * FROM remediation_plans WHERE incident_id = $1 ORDER BY created_at DESC`,
    [incidentId]
  );
}

export async function decideRecoveryPlan(incidentId, decision, actor = "sre-operator") {
  const plan = await getRecoveryPlan(incidentId);
  if (!plan) return { error: "Recovery plan not found", status: 404 };

  if (decision === "APPROVED" && plan.actions?.safety_overall === "BLOCKED") {
    return { error: "Cannot approve a plan blocked by a hard safety gate", status: 400 };
  }

  const updated = await sql.query(
    `UPDATE remediation_plans SET approval_state = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [decision, plan.id]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      incidentId,
      decision === "APPROVED" ? "r4_plan_approved" : "r4_plan_rejected",
      actor,
      `Recovery plan ${decision.toLowerCase()} by ${actor}`,
      JSON.stringify({ plan_id: plan.id }),
    ]
  );

  return { data: updated[0] };
}
