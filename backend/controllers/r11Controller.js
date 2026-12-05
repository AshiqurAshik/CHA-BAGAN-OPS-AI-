import {
  advanceGitSagaStep,
  approveGitSagaStep,
  compensateGitSaga,
  getGitSagaForIncident,
  planGitRemediationSaga,
} from "../services/r11GitSagaService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

function parseScenario(req) {
  const raw = req.query?.scenarioId || req.body?.scenarioId || null;
  if (!raw) return null;
  return String(raw).toUpperCase() === "DEMO" ? "DEMO" : "LIVE";
}

export async function postPlanGitSaga(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await planGitRemediationSaga(id, {
      ...(req.body || {}),
      scenarioId: parseScenario(req),
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R11 postPlanGitSaga error:", err.message);
    res.status(500).json({ success: false, message: "Failed to plan Git remediation saga" });
  }
}

export async function getGitSaga(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ success: false, message: "Invalid incident ID" });
  }
  try {
    const data = await getGitSagaForIncident(id, { scenarioId: parseScenario(req) });
    if (!data) {
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error("R11 getGitSaga error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load Git remediation saga" });
  }
}

export async function postApproveGitSaga(req, res) {
  const { id, sagaId } = req.params;
  if (!isValidUuid(id) || !isValidUuid(sagaId)) {
    return res.status(400).json({ success: false, message: "Invalid incident or saga ID" });
  }
  const { approver, approver_role, approved_commit, rationale } = req.body || {};
  if (!approver || String(approver).trim().length < 2) {
    return res.status(400).json({ success: false, message: "Named human approver is required" });
  }
  try {
    const data = await approveGitSagaStep(id, sagaId, {
      approver: String(approver).trim(),
      approver_role,
      approved_commit,
      rationale,
    });
    if (!data) {
      return res.status(404).json({ success: false, message: "Saga not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(409).json({ success: false, message: err.message });
  }
}

export async function postAdvanceGitSaga(req, res) {
  const { id, sagaId } = req.params;
  if (!isValidUuid(id) || !isValidUuid(sagaId)) {
    return res.status(400).json({ success: false, message: "Invalid incident or saga ID" });
  }
  const { step, ci_status, merge_commit, live_value } = req.body || {};
  if (!["CI_PASS", "MERGE", "SYNC_CONFIRMED", "VERIFY_HANDOFF"].includes(step)) {
    return res.status(400).json({ success: false, message: "Invalid saga step to advance" });
  }
  try {
    const data = await advanceGitSagaStep(id, sagaId, { step, ci_status, merge_commit, live_value });
    if (!data) {
      return res.status(404).json({ success: false, message: "Saga not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(409).json({ success: false, message: err.message });
  }
}

export async function postCompensateGitSaga(req, res) {
  const { id, sagaId } = req.params;
  if (!isValidUuid(id) || !isValidUuid(sagaId)) {
    return res.status(400).json({ success: false, message: "Invalid incident or saga ID" });
  }
  try {
    const data = await compensateGitSaga(id, sagaId, req.body || {});
    if (!data) {
      return res.status(404).json({ success: false, message: "Saga not found" });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to compensate Git saga" });
  }
}
