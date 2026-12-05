import {
  approveAndResumeWorkflow,
  getWorkflowRun,
  pauseWorkflow,
  rejectAndPauseWorkflow,
  resumeWorkflow,
  retryFailedStage,
  startCompleteWorkflow,
} from "../services/incidentWorkflowService.js";

function resolveActor(req) {
  return String(req.headers["x-operator-actor"] || req.body?.actor || "demo-operator");
}

export async function fetchWorkflowRun(req, res) {
  try {
    const data = await getWorkflowRun(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function postStartWorkflow(req, res) {
  try {
    const data = await startCompleteWorkflow(req.params.id, { actor: resolveActor(req) });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function postPauseWorkflow(req, res) {
  try {
    const data = await pauseWorkflow(req.params.id, { actor: resolveActor(req) });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function postResumeWorkflow(req, res) {
  try {
    const data = await resumeWorkflow(req.params.id, { actor: resolveActor(req) });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function postRetryWorkflow(req, res) {
  try {
    const data = await retryFailedStage(req.params.id, { actor: resolveActor(req) });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function postApproveWorkflow(req, res) {
  try {
    const data = await approveAndResumeWorkflow(req.params.id, {
      actor: resolveActor(req),
      explanation: req.body?.explanation || req.body?.notes || "",
      corrected_cause: req.body?.corrected_cause || null,
    });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}

export async function postRejectWorkflow(req, res) {
  try {
    const data = await rejectAndPauseWorkflow(req.params.id, {
      actor: resolveActor(req),
      reason: req.body?.reason || "Rejected by operator",
    });
    if (!data) return res.status(404).json({ success: false, message: "Incident not found" });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}
