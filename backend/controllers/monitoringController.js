import {
  getLiveApiMetricsSnapshot,
  getMetricsHistory,
  getMetricsRegistryContentType,
  getPrometheusMetricsText,
} from "../services/monitoringMetricsService.js";
import { logEventBus, queryStructuredLogs } from "../services/monitoringLoggerService.js";
import {
  acknowledgeMonitoringAlert,
  alertEventBus,
  checkPlatformServicesHealth,
  evaluateMonitoringSlo,
  listMonitoringAlerts,
  listMonitoringSloConfigs,
  queryDistributedTraces,
  upsertMonitoringSloConfig,
} from "../services/monitoringPlatformService.js";

const ADMIN_ROLES = new Set(["admin", "sre-operator", "incident-commander", "demo-operator"]);

export function requireMonitoringAdmin(req, res, next) {
  const role = String(req.headers["x-operator-role"] || req.body?.role || "sre-operator").toLowerCase();
  if (!ADMIN_ROLES.has(role)) {
    return res.status(403).json({
      success: false,
      message: `Role '${role}' is not authorized for monitoring administration`,
    });
  }
  next();
}

export async function getPrometheusScrape(_req, res) {
  try {
    const text = await getPrometheusMetricsText();
    res.set("Content-Type", getMetricsRegistryContentType());
    res.send(text);
  } catch (err) {
    res.status(500).send(`# Error collecting metrics: ${err.message}\n`);
  }
}

export async function getMonitoringOverview(_req, res) {
  try {
    const [metrics, health, sloEval, alerts] = await Promise.all([
      getLiveApiMetricsSnapshot(),
      checkPlatformServicesHealth(),
      evaluateMonitoringSlo("cha-bagan-backend"),
      listMonitoringAlerts({ status: "ACTIVE" }),
    ]);
    res.json({
      success: true,
      data: {
        overall_status: health.overall_status,
        metrics,
        health,
        slo_evaluation: sloEval,
        active_alerts_count: alerts.length,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringMetrics(req, res) {
  try {
    const windowMs = Number(req.query.windowMs) || 60000;
    const service = req.query.service || null;
    const data = await getLiveApiMetricsSnapshot({ windowMs, service });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringMetricsHistory(req, res) {
  try {
    const limit = Number(req.query.limit) || 60;
    res.json({ success: true, data: getMetricsHistory({ limit }) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringLogs(req, res) {
  try {
    const data = await queryStructuredLogs({
      level: req.query.level || null,
      service: req.query.service || null,
      search: req.query.search || null,
      traceId: req.query.traceId || null,
      from: req.query.from || null,
      to: req.query.to || null,
      limit: Number(req.query.limit) || 100,
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export function streamMonitoringLogs(req, res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const onLog = (entry) => {
    res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    res.write(`: heartbeat\n\n`);
  }, 15000);

  logEventBus.on("log", onLog);
  req.on("close", () => {
    clearInterval(heartbeat);
    logEventBus.off("log", onLog);
    res.end();
  });
}

export async function getMonitoringTraces(req, res) {
  try {
    const data = await queryDistributedTraces({
      service: req.query.service || null,
      traceId: req.query.traceId || null,
      limit: Number(req.query.limit) || 30,
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringTraceDetail(req, res) {
  try {
    const data = await queryDistributedTraces({ traceId: req.params.traceId });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringHealth(_req, res) {
  try {
    const health = await checkPlatformServicesHealth();
    res.json({ success: true, data: health });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringSloConfigs(_req, res) {
  try {
    const configs = await listMonitoringSloConfigs();
    res.json({ success: true, data: configs });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function postOrPutMonitoringSlo(req, res) {
  const { availability_target, latency_target_ms, evaluation_window_days } = req.body || {};
  if (
    availability_target !== undefined &&
    (Number.isNaN(Number(availability_target)) || Number(availability_target) <= 0 || Number(availability_target) >= 100)
  ) {
    return res.status(400).json({ success: false, message: "availability_target must be between 0 and 100" });
  }
  if (latency_target_ms !== undefined && Number(latency_target_ms) <= 0) {
    return res.status(400).json({ success: false, message: "latency_target_ms must be positive" });
  }
  if (evaluation_window_days !== undefined && Number(evaluation_window_days) <= 0) {
    return res.status(400).json({ success: false, message: "evaluation_window_days must be positive" });
  }
  try {
    const actor = String(req.headers["x-operator-id"] || req.body?.actor || "admin");
    const saved = await upsertMonitoringSloConfig(req.body, actor);
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringSloEvaluation(req, res) {
  try {
    const svc = req.query.service || "cha-bagan-backend";
    const data = await evaluateMonitoringSlo(svc);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringErrorBudget(req, res) {
  try {
    const svc = req.query.service || "cha-bagan-backend";
    const evalRes = await evaluateMonitoringSlo(svc);
    res.json({ success: true, data: { status: evalRes.status, error_budget: evalRes.error_budget, config: evalRes.config } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getMonitoringAlerts(req, res) {
  try {
    const alerts = await listMonitoringAlerts({ status: req.query.status || "ALL" });
    res.json({ success: true, data: alerts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export function streamMonitoringAlerts(req, res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const onAlert = (alert) => {
    res.write(`event: alert\ndata: ${JSON.stringify(alert)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    res.write(`: heartbeat\n\n`);
  }, 15000);

  alertEventBus.on("alert", onAlert);
  req.on("close", () => {
    clearInterval(heartbeat);
    alertEventBus.off("alert", onAlert);
    res.end();
  });
}

export async function patchAcknowledgeAlert(req, res) {
  try {
    const actor = String(req.headers["x-operator-id"] || req.body?.actor || "sre-operator");
    const updated = await acknowledgeMonitoringAlert(req.params.id, actor);
    if (!updated) {
      return res.status(404).json({ success: false, message: "Alert not found" });
    }
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}
