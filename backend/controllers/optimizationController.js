import {
  approveRecommendation,
  executeRecommendation,
  getOptimizationOverview,
  getOptimizationPolicy,
  getRecommendationById,
  listOptimizationHistory,
  listRecommendations,
  rejectRecommendation,
  rollbackOptimizationExecution,
  runOptimizationAnalysisCycle,
  updateOptimizationPolicy,
  verifyOptimizationExecution,
} from "../services/optimizationExecutionService.js";
import { analyzePerformanceAndTrends, collectOptimizationTelemetry } from "../services/optimizationAnalysisService.js";

const OPTIMIZATION_ROLES = new Set(["admin", "sre-operator", "incident-commander", "demo-operator"]);

export function requireOptimizationRole(req, res, next) {
  const role = String(req.headers["x-operator-role"] || req.body?.role || "sre-operator").toLowerCase();
  if (!OPTIMIZATION_ROLES.has(role)) {
    return res.status(403).json({
      success: false,
      message: `Role '${role}' is not authorized for optimization control`,
    });
  }
  req.operatorActor = String(req.headers["x-operator-actor"] || req.body?.actor || role);
  next();
}

export async function getOverview(req, res) {
  try {
    const serviceName = req.query.service || "cha-bagan-backend";
    const data = await getOptimizationOverview({ serviceName });
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function getLiveMetrics(req, res) {
  try {
    const serviceName = req.query.service || "cha-bagan-backend";
    const telemetry = await collectOptimizationTelemetry({ serviceName });
    const analysis = analyzePerformanceAndTrends(telemetry);
    return res.json({ success: true, data: { telemetry, analysis } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function getPredictions(req, res) {
  try {
    const serviceName = req.query.service || "cha-bagan-backend";
    const telemetry = await collectOptimizationTelemetry({ serviceName });
    const analysis = analyzePerformanceAndTrends(telemetry);
    return res.json({
      success: true,
      data: {
        service_name: serviceName,
        predictions: analysis.predictions,
        trends: analysis.trends,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function triggerAnalysis(req, res) {
  try {
    const serviceName = req.body?.service_name || "cha-bagan-backend";
    const overrides = req.body?.overrides || null;
    const data = await runOptimizationAnalysisCycle({
      serviceName,
      overrides,
      actor: req.operatorActor || "sre-operator",
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function getRecommendations(req, res) {
  try {
    const rows = await listRecommendations({
      serviceName: req.query.service || null,
      status: req.query.status || null,
      limit: req.query.limit || 50,
    });
    return res.json({ success: true, data: rows });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function getRecommendationDetail(req, res) {
  try {
    const row = await getRecommendationById(req.params.id);
    if (!row) {
      return res.status(404).json({ success: false, message: "Recommendation not found" });
    }
    return res.json({ success: true, data: row });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function approveRecommendationHandler(req, res) {
  try {
    const row = await approveRecommendation(req.params.id, req.operatorActor || "sre-operator");
    return res.json({ success: true, data: row });
  } catch (err) {
    const code = err.message.includes("not found") ? 404 : 400;
    return res.status(code).json({ success: false, message: err.message });
  }
}

export async function rejectRecommendationHandler(req, res) {
  try {
    const row = await rejectRecommendation(
      req.params.id,
      req.operatorActor || "sre-operator",
      req.body?.reason || "Rejected by operator"
    );
    return res.json({ success: true, data: row });
  } catch (err) {
    const code = err.message.includes("not found") ? 404 : 400;
    return res.status(code).json({ success: false, message: err.message });
  }
}

export async function executeRecommendationHandler(req, res) {
  try {
    const data = await executeRecommendation(req.params.id, {
      actor: req.operatorActor || "sre-operator",
    });
    return res.json({ success: true, data });
  } catch (err) {
    const status = err.message.includes("not found")
      ? 404
      : err.message.includes("blocked") || err.message.includes("Approval") || err.message.includes("Emergency")
        ? 409
        : 400;
    return res.status(status).json({ success: false, message: err.message });
  }
}

export async function verifyRecommendationHandler(req, res) {
  try {
    const data = await verifyOptimizationExecution(req.params.id, {
      postMetricsOverride: req.body?.post_metrics || null,
      actor: req.operatorActor || "autonomous-verifier",
    });
    return res.json({ success: true, data });
  } catch (err) {
    const code = err.message.includes("not found") ? 404 : 400;
    return res.status(code).json({ success: false, message: err.message });
  }
}

export async function rollbackRecommendationHandler(req, res) {
  try {
    const row = await rollbackOptimizationExecution(req.params.id, {
      reason: req.body?.reason || "Manual operator rollback",
      actor: req.operatorActor || "sre-operator",
    });
    return res.json({ success: true, data: row });
  } catch (err) {
    const code = err.message.includes("not found") ? 404 : 400;
    return res.status(code).json({ success: false, message: err.message });
  }
}

export async function getHistory(req, res) {
  try {
    const rows = await listOptimizationHistory({
      serviceName: req.query.service || null,
      outcome: req.query.outcome || null,
      limit: req.query.limit || 50,
    });
    return res.json({ success: true, data: rows });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function getPolicies(req, res) {
  try {
    const policy = await getOptimizationPolicy();
    return res.json({ success: true, data: policy });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export async function putPolicies(req, res) {
  try {
    const policy = await updateOptimizationPolicy(req.body || {}, req.operatorActor || "sre-operator");
    return res.json({ success: true, data: policy });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}
