import { listIncidents } from "../services/r2EvidenceService.js";
import {
  getAttribution,
  getCandidates,
  getEvidence,
  startAttribution,
  submitHumanReview,
} from "../services/r2Service.js";
import { getBlastRadius, runBlastRadiusAssessment } from "../services/r3Service.js";
import { decideRecoveryPlan, generateRecoveryPlan, getRecoveryPlan } from "../services/r4Service.js";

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
    const plan = await generateRecoveryPlan(id);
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
