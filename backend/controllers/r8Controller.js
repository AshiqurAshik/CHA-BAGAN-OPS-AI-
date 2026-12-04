import { evaluateAdvancedSlo } from "../services/r8SloEvaluationService.js";
import { exportSloRulesYaml } from "../services/r8RuleExportService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

function parseEvalParams(req) {
  const q = req.query || {};
  const b = req.body || {};
  const scenarioId = String(q.scenarioId || b.scenarioId || "LIVE");
  const hours = Math.min(72, Math.max(1, Number(q.hours || b.hours) || 72));
  const from = q.from || b.from || null;
  const to = q.to || b.to || null;
  const merchantId = q.merchantId || b.merchantId || null;
  const sloType = String(q.sloType || b.sloType || "all").toLowerCase();
  const latencyObjectiveMs = Math.max(1, Number(q.latencyObjectiveMs || b.latencyObjectiveMs) || 250);
  const p99ObjectiveMs = Math.max(1, Number(q.p99ObjectiveMs || b.p99ObjectiveMs) || 500);
  const minTrafficRequests = Math.max(1, Number(q.minTrafficRequests || b.minTrafficRequests) || 100);
  const persist = req.method === "POST" || q.persist === "true" || b.persist === true;

  return {
    scenarioId,
    hours,
    from,
    to,
    merchantId,
    sloType,
    latencyObjectiveMs,
    p99ObjectiveMs,
    minTrafficRequests,
    persist,
  };
}

function ok(res, data, scenarioId = "LIVE") {
  return res.json({
    success: true,
    data,
    meta: {
      timestamp: new Date().toISOString(),
      scenario: scenarioId,
      timezone: "Asia/Dhaka (UTC+6)",
    },
  });
}

function fail(res, status, code, message) {
  return res.status(status).json({
    success: false,
    message,
    error: { code, message, stage: "R8_SLO" },
  });
}

async function runEval(req, res, selector = (d) => d) {
  const { serviceId } = req.params;
  if (!isValidUuid(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  const params = parseEvalParams(req);
  try {
    const result = await evaluateAdvancedSlo({ serviceId, ...params });
    if (!result) return fail(res, 404, "SERVICE_NOT_FOUND", "Service not found");
    if (result.error) return fail(res, result.status || 404, result.code || "R8_EVAL_ERROR", result.error);
    return ok(res, selector(result), params.scenarioId);
  } catch (error) {
    console.error("R8 evaluation error:", error.message);
    return fail(res, 500, "R8_EVALUATION_FAILED", error.message);
  }
}

export async function getAdvancedSlo(req, res) {
  return runEval(req, res);
}

export async function getAdvancedAlerts(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    status: d.alerts.overall_status,
    alerts: d.alerts,
    no_data_alert: d.telemetry_integrity.no_data_alert,
  }));
}

export async function getAdvancedIntegrity(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    status: d.telemetry_integrity.no_data_alert.status === "FIRING" ? "NO_DATA" : d.status,
    telemetry_integrity: d.telemetry_integrity,
  }));
}

export async function getAdvancedLatency(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    availability_sli: d.overview.overall_sli,
    latency_slo: d.latency_slo,
  }));
}

export async function getAdvancedMerchants(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    merchant_slo: d.merchant_slo,
  }));
}

export async function getAdvancedLowTraffic(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    low_traffic_guard: d.low_traffic_guard,
    merchant_slo: d.merchant_slo,
  }));
}

export async function getAdvancedPerspectives(req, res) {
  return runEval(req, res, (d) => ({
    service: d.service,
    scenario_id: d.scenario_id,
    occurrences_vs_timeslices: d.occurrences_vs_timeslices,
  }));
}

export async function getAdvancedRuleExport(req, res) {
  const { serviceId } = req.params;
  if (!isValidUuid(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  const format = req.query.format || "prometheus";
  const latencyObjectiveMs = Math.max(1, Number(req.query.latencyObjectiveMs) || 250);
  const minTrafficRequests = Math.max(1, Number(req.query.minTrafficRequests) || 100);
  const download = req.query.download === "true" || req.query.download === "1";

  try {
    const exported = await exportSloRulesYaml({
      serviceId,
      format,
      latencyObjectiveMs,
      minTrafficRequests,
    });
    if (!exported) return fail(res, 404, "SERVICE_NOT_FOUND", "Service not found");
    if (exported.error) return fail(res, exported.status || 404, exported.code, exported.error);

    if (download) {
      res.setHeader("Content-Type", "application/yaml; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.yaml);
    }

    return ok(res, exported, req.query.scenarioId || "LIVE");
  } catch (error) {
    console.error("R8 YAML export error:", error.message);
    return fail(res, 500, "R8_EXPORT_FAILED", error.message);
  }
}
