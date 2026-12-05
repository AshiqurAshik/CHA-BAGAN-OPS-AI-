import {
  getAttributionCausalChain,
  getAttributionEvidence,
  getHypothesisById,
  getInvestigationHypotheses,
  getLatestMultiSourceAttribution,
  getR2Comparison,
  runMultiSourceAttribution,
  submitAttributionReview,
} from "../services/r10DecisionService.js";
import { getIndexedEvidenceById } from "../services/r9EvidenceContextService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_R10_REVIEW_DECISIONS = new Set([
  "CONFIRM_ATTRIBUTION",
  "ACCEPT_PROBABLE",
  "SELECT_ALTERNATIVE",
  "MARK_INCONCLUSIVE",
  "REQUEST_MORE_INVESTIGATION",
]);

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

function parseScenario(req) {
  const raw = req.query?.scenarioId || req.body?.scenarioId || null;
  if (!raw) return null;
  return String(raw).toUpperCase() === "DEMO" ? "DEMO" : "LIVE";
}

export async function postMultiSourceAttribution(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  const scenarioId = parseScenario(req);
  const refreshEvidence = Boolean(req.body?.refreshEvidence ?? req.query?.refreshEvidence === "true");
  const useGemini = req.body?.useGemini !== false;
  try {
    const data = await runMultiSourceAttribution(id, { scenarioId, refreshEvidence, useGemini });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data, meta: { scenario: data.scenario_id, timestamp: new Date().toISOString() } });
  } catch (err) {
    console.error("R10 postMultiSourceAttribution error:", err.message);
    res.status(500).json({ success: false, message: "Failed to run multi-source attribution" });
  }
}

export async function getMultiSourceAttribution(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  const scenarioId = parseScenario(req);
  const version = req.query?.version ? Number(req.query.version) : null;
  try {
    const data = await getLatestMultiSourceAttribution(id, { scenarioId, version });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data, meta: { scenario: data.scenario_id, timestamp: new Date().toISOString() } });
  } catch (err) {
    console.error("R10 getMultiSourceAttribution error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load multi-source attribution" });
  }
}

export async function getHypotheses(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await getInvestigationHypotheses(id, {
      scenarioId: parseScenario(req),
      version: req.query?.version ? Number(req.query.version) : null,
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R10 getHypotheses error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load hypotheses" });
  }
}

export async function getHypothesisDetail(req, res) {
  const { id, hypothesisId } = req.params;
  if (!isValidUuid(id) || !isValidUuid(hypothesisId)) {
    return res.status(400).json({ success: false, message: "Invalid incident or hypothesis ID" });
  }
  try {
    const hyp = await getHypothesisById(id, hypothesisId, { scenarioId: parseScenario(req) });
    if (!hyp) {
      return res.status(404).json({ success: false, message: "Hypothesis not found" });
    }
    res.json({ success: true, data: hyp });
  } catch (err) {
    console.error("R10 getHypothesisDetail error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load hypothesis detail" });
  }
}

export async function getMultiSourceEvidence(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await getAttributionEvidence(id, {
      scenarioId: parseScenario(req),
      sourceCategory: req.query?.sourceCategory || null,
      qualityStatus: req.query?.qualityStatus || null,
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R10 getMultiSourceEvidence error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load attribution evidence" });
  }
}

export async function getMultiSourceEvidenceDetail(req, res) {
  const { id, evidenceId } = req.params;
  if (!isValidUuid(id) || !isValidUuid(evidenceId)) {
    return res.status(400).json({ success: false, message: "Invalid incident or evidence ID" });
  }
  try {
    const rec = await getIndexedEvidenceById(evidenceId, { scenarioId: parseScenario(req) });
    if (!rec || rec.incident_id !== id) {
      return res.status(404).json({ success: false, message: "Evidence record not found for incident" });
    }
    res.json({ success: true, data: rec });
  } catch (err) {
    console.error("R10 getMultiSourceEvidenceDetail error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load evidence detail" });
  }
}

export async function getCausalChain(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await getAttributionCausalChain(id, {
      scenarioId: parseScenario(req),
      version: req.query?.version ? Number(req.query.version) : null,
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R10 getCausalChain error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load causal chain" });
  }
}

export async function getComparisonWithR2(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await getR2Comparison(id, {
      scenarioId: parseScenario(req),
      version: req.query?.version ? Number(req.query.version) : null,
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R10 getComparisonWithR2 error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load R2 comparison" });
  }
}

export async function postR10Review(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  const { investigation_id, reviewer_id, review_decision, corrected_hypothesis_id, explanation, scenarioId } =
    req.body || {};
  if (!VALID_R10_REVIEW_DECISIONS.has(review_decision)) {
    return res.status(400).json({ success: false, message: "Invalid R10 review_decision" });
  }
  if (!explanation || String(explanation).trim().length < 3) {
    return res.status(400).json({ success: false, message: "A review explanation/reason is required" });
  }
  if (review_decision === "SELECT_ALTERNATIVE" && !isValidUuid(corrected_hypothesis_id)) {
    return res.status(400).json({
      success: false,
      message: "corrected_hypothesis_id is required when selecting an alternative hypothesis",
    });
  }
  try {
    const data = await submitAttributionReview(id, {
      investigation_id,
      reviewer_id: reviewer_id || "sre-operator",
      review_decision,
      corrected_hypothesis_id,
      explanation: String(explanation).trim(),
      scenarioId: scenarioId || parseScenario(req),
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Investigation or incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R10 postR10Review error:", err.message);
    res.status(500).json({ success: false, message: "Failed to submit R10 attribution review" });
  }
}
