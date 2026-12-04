import { sql } from "../config/neon.js";
import { resolveExactTarget } from "../adapters/simulatedClusterAdapter.js";
import { getIncidentById } from "./r2EvidenceService.js";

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

function selectRecommendedAction(incident) {
  const mechanism = incident.attributed_cause?.deterministic_mechanism?.mechanism || null;
  const severity = incident.blast_radius?.severity || incident.severity || "SEV-3";

  const candidateTarget =
    incident.attributed_cause?.validated_attribution?.candidate_change?.object_name ||
    incident.service_name;
  const exactResource = resolveExactTarget(candidateTarget);

  if (exactResource && (mechanism === "connection_pool_overflow" || mechanism === "deadline_exceeded")) {
    return {
      ladder_level: 5,
      action_name: "Roll Back",
      action_type: "CLUSTER_ACTION",
      executable: true,
      target: exactResource.target,
      target_kind: exactResource.kind,
      target_field: exactResource.field,
      reason: `Mechanism '${mechanism}' indicates a configuration regression on '${exactResource.target}'; rolling back.`,
      idempotency_class: "IDEMPOTENT",
      reversibility_class: "REVERSIBLE",
      undo_procedure: "Re-apply the reverted configuration revision if needed.",
      expected_outcome: "Restore normal pool/timeout behavior and reduce user-visible error rate.",
    };
  }

  if (exactResource && mechanism === "mesh_rate_limit_shedding") {
    return {
      ladder_level: 3,
      action_name: "Circuit-Break",
      action_type: "CLUSTER_ACTION",
      executable: true,
      target: exactResource.target,
      target_kind: exactResource.kind,
      target_field: exactResource.field,
      reason: "Mesh-level rate-limit shedding detected; circuit-breaking protects upstream capacity.",
      idempotency_class: "IDEMPOTENT",
      reversibility_class: "REVERSIBLE",
      undo_procedure: "Remove or relax circuit-breaker override.",
      expected_outcome: "Prevent cascading retries and stabilize upstream.",
    };
  }

  return {
    ladder_level: 7,
    action_name: "Escalate to Human",
    action_type: "WORKFLOW_ACTION",
    executable: false,
    target: incident.service_name,
    target_kind: null,
    target_field: null,
    reason: exactResource
      ? "Root cause is unattributed or severity requires operator judgment."
      : `No supported simulated cluster resource exists for '${incident.service_name}'; human escalation required.`,
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    undo_procedure: "N/A (human escalation)",
    expected_outcome: "Operator reviews evidence and selects safe mitigation.",
  };
}

export async function generateRecoveryPlan(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const existing = await sql.query(
    `SELECT * FROM remediation_plans WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [incidentId]
  );
  if (existing.length > 0 && existing[0].approval_state === "PENDING") {
    return existing[0];
  }

  const action = selectRecommendedAction(incident);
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
    recent_human_change: Boolean(incident.attributed_cause?.human_review),
    is_emergency_change: false,
    controller_owned: false,
    maintenance_window_ok: true,
  });

  const actionsPayload = {
    recommended: action,
    safety_gates: safety.gates,
    safety_overall: safety.overall,
    ladder: RECOVERY_LADDER,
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

  await sql.query(
    `UPDATE incidents SET status = $1 WHERE id = $2`,
    [safety.requires_approval ? "AWAITING_APPROVAL" : "PLANNING", incidentId]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'r4_plan_generated', 'r4-recovery-planner', $3, $4::jsonb)`,
    [
      incidentId,
      incident.service_id,
      `Recovery plan generated: ${action.action_name} (Level ${action.ladder_level}, ${approvalState})`,
      JSON.stringify({ ladder_level: action.ladder_level, approval_state: approvalState }),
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
