import { listIncidents } from "../services/r2EvidenceService.js";
import {
  getAttribution,
  getCandidates,
  getEvidence,
  startAttribution,
  submitHumanReview,
} from "../services/r2Service.js";
import { getBlastRadius, runBlastRadiusAssessment } from "../services/r3Service.js";
import { decideRecoveryPlan, generateRecoveryPlan, getRecoveryPlan, listRecoveryPlans } from "../services/r4Service.js";
import {
  generateSimulatedPostActionTelemetry,
  getVerificationState,
  verifyIncidentRecovery,
} from "../services/r6VerificationService.js";
import { closeIncident, reopenIncident, resumeEscalatedIncident } from "../services/r6ClosureService.js";
import { executeR1ToR6Chain } from "../services/r1ToR6OrchestratorService.js";
import { postR10Review } from "./r10Controller.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_REVIEW_ACTIONS = new Set(["confirm", "correct", "reject"]);

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

export async function getIncidents(_req, res) {
  try {
    const rows = await listIncidents();
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error("Error listing incidents:", error.message);
    res.status(500).json({ success: false, message: "Failed to list incidents" });
  }
}

export async function postAttribution(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await startAttribution(id);
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error running attribution:", error.message);
    res.status(500).json({ success: false, message: "Failed to run attribution" });
  }
}

export async function fetchAttribution(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await getAttribution(id);
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error fetching attribution:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch attribution" });
  }
}

export async function fetchEvidence(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await getEvidence(id);
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error fetching evidence:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch evidence" });
  }
}

export async function fetchCandidates(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await getCandidates(id);
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error fetching candidates:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch candidates" });
  }
}

export async function postHumanReview(req, res) {
  if (req.body?.review_decision || req.body?.investigation_id) {
    return postR10Review(req, res);
  }
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  const { action, corrected_cause, explanation, reviewer } = req.body || {};
  if (!VALID_REVIEW_ACTIONS.has(action)) {
    return res.status(400).json({ success: false, message: "action must be confirm, correct, or reject" });
  }
  if (action === "correct" && !corrected_cause) {
    return res.status(400).json({ success: false, message: "corrected_cause is required when action is correct" });
  }
  try {
    const result = await submitHumanReview(id, { action, corrected_cause, explanation, reviewer });
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error submitting human review:", error.message);
    res.status(500).json({ success: false, message: "Failed to submit human review" });
  }
}

export async function postBlastRadius(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await runBlastRadiusAssessment(id, { persist: true });
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error running blast radius:", error.message);
    res.status(500).json({ success: false, message: "Failed to run blast radius assessment" });
  }
}

export async function fetchBlastRadius(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await getBlastRadius(id);
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error fetching blast radius:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch blast radius" });
  }
}

export async function postRecoveryPlan(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const plan = await generateRecoveryPlan(id, {
      force: Boolean(req.body?.force || req.body?.regenerate),
    });
    if (!plan) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: plan });
  } catch (error) {
    console.error("Error generating recovery plan:", error.message);
    res.status(500).json({ success: false, message: "Failed to generate recovery plan" });
  }
}

export async function fetchRecoveryPlan(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const plan = await getRecoveryPlan(id);
    res.json({ success: true, data: plan });
  } catch (error) {
    console.error("Error fetching recovery plan:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch recovery plan" });
  }
}

export async function fetchRecoveryPlans(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const plans = await listRecoveryPlans(id);
    res.json({ success: true, data: plans });
  } catch (error) {
    console.error("Error fetching recovery plans:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch recovery plans" });
  }
}

export async function postApproveRecoveryPlan(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await decideRecoveryPlan(id, "APPROVED", req.body?.actor || "sre-operator");
    if (result.error) {
      return res.status(result.status).json({ success: false, message: result.error });
    }
    res.json({ success: true, data: result.data });
  } catch (error) {
    console.error("Error approving recovery plan:", error.message);
    res.status(500).json({ success: false, message: "Failed to approve recovery plan" });
  }
}

export async function postRejectRecoveryPlan(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await decideRecoveryPlan(id, "REJECTED", req.body?.actor || "sre-operator");
    if (result.error) {
      return res.status(result.status).json({ success: false, message: result.error });
    }
    res.json({ success: true, data: result.data });
  } catch (error) {
    console.error("Error rejecting recovery plan:", error.message);
    res.status(500).json({ success: false, message: "Failed to reject recovery plan" });
  }
}

export async function postVerification(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid incident ID",
      error: { code: "INVALID_INCIDENT_ID", message: "Invalid incident ID", stage: "R6_VERIFICATION", incident_id: id },
    });
  }
  try {
    const rawLatObj = req.body?.latency_objective_ms ?? req.query?.latencyObjectiveMs;
    const latencyObjectiveMs =
      rawLatObj !== undefined && rawLatObj !== null && rawLatObj !== "" && !Number.isNaN(Number(rawLatObj))
        ? Math.max(1, Number(rawLatObj))
        : null;
    const result = await verifyIncidentRecovery(id, {
      causeRemoved: req.body?.cause_removed ?? true,
      simulateTelemetry: req.body?.simulate_telemetry ?? null,
      latencyObjectiveMs,
    });
    if (!result) {
      return res.status(404).json({
        success: false,
        message: "Incident not found",
        error: { code: "INCIDENT_NOT_FOUND", message: "Incident not found", stage: "R6_VERIFICATION", incident_id: id },
      });
    }
    if (result.error) {
      return res.status(result.status || 409).json({
        success: false,
        message: result.error,
        error: {
          code: result.code || "VERIFICATION_FAILED",
          message: result.error,
          stage: "R6_VERIFICATION",
          incident_id: id,
        },
      });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error verifying recovery:", error.message);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to verify recovery",
      error: {
        code: error.code || "VERIFICATION_ERROR",
        message: error.message || "Failed to verify recovery",
        stage: "R6_VERIFICATION",
        incident_id: id,
      },
    });
  }
}

export async function postSimulatePostActionTelemetry(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid incident ID",
      error: { code: "INVALID_INCIDENT_ID", message: "Invalid incident ID", stage: "R6_SIMULATED_TELEMETRY", incident_id: id },
    });
  }
  try {
    const result = await generateSimulatedPostActionTelemetry(id, {
      health: req.body?.health || "healthy",
      count: req.body?.count || 50,
      scenarioId: req.body?.scenario_id || null,
    });
    if (!result) {
      return res.status(404).json({
        success: false,
        message: "Incident not found",
        error: { code: "INCIDENT_NOT_FOUND", message: "Incident not found", stage: "R6_SIMULATED_TELEMETRY", incident_id: id },
      });
    }
    if (result.error) {
      return res.status(result.status || 409).json({
        success: false,
        message: result.error,
        error: {
          code: result.code || "SIMULATION_FAILED",
          message: result.error,
          stage: "R6_SIMULATED_TELEMETRY",
          incident_id: id,
        },
      });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error generating simulated post-action telemetry:", error.message);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to generate simulated post-action telemetry",
      error: {
        code: error.code || "SIMULATION_ERROR",
        message: error.message || "Failed to generate simulated post-action telemetry",
        stage: "R6_SIMULATED_TELEMETRY",
        incident_id: id,
      },
    });
  }
}

export async function fetchVerification(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const state = await getVerificationState(id);
    if (!state) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data: state });
  } catch (error) {
    console.error("Error fetching verification state:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch verification state" });
  }
}

export async function postClosure(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await closeIncident(id, {
      rationale: req.body?.rationale,
      actor: req.user?.username || "sre-operator",
      role: req.user?.role || "sre-operator",
    });
    if (!result) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    if (result.error) {
      return res.status(result.status || 409).json({
        success: false,
        error: { code: result.error, message: result.message, stage: "R6_CLOSURE", incident_id: id },
      });
    }
    res.json({ success: true, data: result.data });
  } catch (error) {
    console.error("Error closing incident:", error.message);
    res.status(500).json({ success: false, message: "Failed to close incident" });
  }
}

export async function postResume(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await resumeEscalatedIncident(id, {
      actor: req.user?.username || req.body?.actor || "sre-operator",
      role: req.user?.role || req.body?.role || "sre-operator",
      reason: req.body?.reason,
    });
    if (!result) return res.status(404).json({ success: false, message: "Incident not found" });
    if (result.error) return res.status(result.status).json({ success: false, error: { code: result.error, message: result.message } });
    res.json({ success: true, data: result.data });
  } catch (error) {
    console.error("Error resuming incident:", error.message);
    res.status(500).json({ success: false, message: "Failed to resume incident" });
  }
}

export async function postReopen(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await reopenIncident(id, {
      actor: req.user?.username || req.body?.actor || "sre-operator",
      role: req.user?.role || req.body?.role || "sre-operator",
      reason: req.body?.reason,
    });
    if (!result) return res.status(404).json({ success: false, message: "Incident not found" });
    if (result.error) return res.status(result.status).json({ success: false, error: { code: result.error, message: result.message } });
    res.json({ success: true, data: result.data });
  } catch (error) {
    console.error("Error reopening incident:", error.message);
    res.status(500).json({ success: false, message: "Failed to reopen incident" });
  }
}

export async function fetchErrorBudget(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const state = await getVerificationState(id);
    if (!state) return res.status(404).json({ success: false, message: "Incident not found" });
    res.json({
      success: true,
      data: {
        incident_id: id,
        error_budget_consumed: state.incident.error_budget_consumed,
        error_budget_remaining: state.incident.error_budget_remaining,
        closure_record: state.closure_record,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch error budget" });
  }
}

export async function fetchEscalationBundle(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const state = await getVerificationState(id);
    if (!state) return res.status(404).json({ success: false, message: "Incident not found" });
    const plan = await getRecoveryPlan(id);
    res.json({
      success: true,
      data: {
        incident: state.incident,
        attribution: state.incident.attributed_cause,
        blast_radius: state.incident.blast_radius,
        recovery_plan: plan,
        execution_summary: state.execution_summary,
        verification_history: state.verification_history,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch escalation bundle" });
  }
}

export async function postR1ToR6Chain(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const result = await executeR1ToR6Chain(id, req.body || {});
    if (!result) return res.status(404).json({ success: false, message: "Incident not found" });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("R1-R6 chain error:", error.message);
    res.status(500).json({ success: false, message: "Failed to execute R1-R6 chain" });
  }
}
