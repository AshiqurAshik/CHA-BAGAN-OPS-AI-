import { EventEmitter } from "node:events";
import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { ensureMonitoringSchema } from "./monitoringSchema.js";
import { getLiveApiMetricsSnapshot, recordDbMetric } from "./monitoringMetricsService.js";
import { emitStructuredLog } from "./monitoringLoggerService.js";

export const alertEventBus = new EventEmitter();
alertEventBus.setMaxListeners(50);

async function probeEndpoint(name, url, timeoutMs = 1200) {
  const start = Date.now();
  const checkedAt = new Date().toISOString();
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    const responseTimeMs = Date.now() - start;
    if (res.ok) {
      return {
        name,
        status: responseTimeMs > 800 ? "DEGRADED" : "HEALTHY",
        response_time_ms: responseTimeMs,
        endpoint: url,
        last_checked_at: checkedAt,
        error: null,
      };
    }
    return {
      name,
      status: "UNHEALTHY",
      response_time_ms: responseTimeMs,
      endpoint: url,
      last_checked_at: checkedAt,
      error: `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      name,
      status: "OFFLINE",
      response_time_ms: Date.now() - start,
      endpoint: url,
      last_checked_at: checkedAt,
      error: err.message || "Unreachable",
    };
  }
}

export async function checkPlatformServicesHealth() {
  await ensureMonitoringSchema();
  const dbStart = Date.now();
  let dbCheck;
  try {
    await sql.query("SELECT 1");
    const dbMs = Date.now() - dbStart;
    recordDbMetric({ durationSec: dbMs / 1000, ok: true, operation: "health_check" });
    dbCheck = {
      name: "PostgreSQL Database",
      status: dbMs > 1500 ? "DEGRADED" : "HEALTHY",
      response_time_ms: dbMs,
      endpoint: "neon-postgresql",
      last_checked_at: new Date().toISOString(),
      error: null,
    };
  } catch (err) {
    recordDbMetric({ durationSec: (Date.now() - dbStart) / 1000, ok: false, operation: "health_check" });
    dbCheck = {
      name: "PostgreSQL Database",
      status: "UNHEALTHY",
      response_time_ms: Date.now() - dbStart,
      endpoint: "neon-postgresql",
      last_checked_at: new Date().toISOString(),
      error: err.message,
    };
  }

  const backendCheck = {
    name: "Node.js Backend",
    status: "HEALTHY",
    response_time_ms: 1,
    endpoint: `http://localhost:${process.env.PORT || 5000}/api/health`,
    last_checked_at: new Date().toISOString(),
    error: null,
  };

  const [otelCol, prom, grafana, loki, jaeger] = await Promise.all([
    probeEndpoint("OpenTelemetry Collector", process.env.OTEL_COLLECTOR_HEALTH_URL || "http://localhost:13133/"),
    probeEndpoint("Prometheus", `${process.env.PROMETHEUS_URL || "http://localhost:9090"}/-/healthy`),
    probeEndpoint("Grafana", `${process.env.GRAFANA_URL || "http://localhost:3001"}/api/health`),
    probeEndpoint("Loki", `${process.env.LOKI_URL || "http://localhost:3100"}/ready`),
    probeEndpoint("Jaeger", `${process.env.JAEGER_URL || "http://localhost:16686"}/`),
  ]);

  const services = [backendCheck, dbCheck, otelCol, prom, grafana, loki, jaeger];
  const unhealthyCount = services.filter((s) => s.status === "UNHEALTHY" || s.status === "OFFLINE").length;
  const degradedCount = services.filter((s) => s.status === "DEGRADED").length;
  const overall =
    dbCheck.status !== "HEALTHY"
      ? "UNHEALTHY"
      : unhealthyCount > 0 || degradedCount > 0
      ? "DEGRADED"
      : "HEALTHY";

  // R13: Record or resolve internal monitoring alerts
  for (const svc of [otelCol, prom, loki, jaeger, dbCheck]) {
    const dedupKey = `r13:infra:${svc.name.toLowerCase().replace(/\s+/g, "_")}`;
    if (svc.status === "OFFLINE" || svc.status === "UNHEALTHY") {
      await upsertMonitoringAlert({
        dedup_key: dedupKey,
        service_name: svc.name,
        alert_type: "PLATFORM_HEALTH",
        severity: svc.name === "PostgreSQL Database" ? "CRITICAL" : "WARNING",
        description: `${svc.name} is ${svc.status}: ${svc.error || "unreachable"}`,
        metadata: { endpoint: svc.endpoint, status: svc.status },
      });
    } else {
      await resolveAlertsByDedupKey(dedupKey);
    }
  }

  return {
    overall_status: overall,
    healthy_count: services.filter((s) => s.status === "HEALTHY").length,
    total_services: services.length,
    services,
    checked_at: new Date().toISOString(),
  };
}

export async function upsertMonitoringAlert({ dedup_key, service_name, alert_type, severity, description, metadata = {} }) {
  await ensureMonitoringSchema();
  const existing = await sql.query(
    `SELECT * FROM monitoring_alerts WHERE dedup_key = $1 AND status IN ('ACTIVE', 'ACKNOWLEDGED') LIMIT 1`,
    [dedup_key]
  );
  if (existing[0]) return existing[0];

  const id = crypto.randomUUID();
  const rows = await sql.query(
    `INSERT INTO monitoring_alerts (id, dedup_key, service_name, alert_type, severity, status, description, metadata)
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7::jsonb)
     RETURNING *`,
    [id, dedup_key, service_name, alert_type, severity, description, JSON.stringify(metadata)]
  );
  const created = rows[0];
  alertEventBus.emit("alert", created);
  emitStructuredLog({ level: severity === "CRITICAL" ? "error" : "warn", service: service_name, message: description });
  return created;
}

export async function resolveAlertsByDedupKey(dedupKey) {
  await ensureMonitoringSchema();
  const updated = await sql.query(
    `UPDATE monitoring_alerts
     SET status = 'RESOLVED', resolved_at = NOW(), updated_at = NOW()
     WHERE dedup_key = $1 AND status IN ('ACTIVE', 'ACKNOWLEDGED')
     RETURNING *`,
    [dedupKey]
  );
  for (const row of updated) {
    alertEventBus.emit("alert", row);
  }
  return updated;
}

export async function listMonitoringSloConfigs() {
  await ensureMonitoringSchema();
  return sql.query(`SELECT * FROM monitoring_slo_configs ORDER BY service_name ASC`);
}

export async function upsertMonitoringSloConfig(payload, actor = "admin") {
  await ensureMonitoringSchema();
  const {
    service_name = "cha-bagan-backend",
    availability_target = 99.9,
    latency_target_ms = 500,
    latency_compliance_pct = 95.0,
    success_rate_target = 99.0,
    evaluation_window_days = 30,
    warning_threshold_pct = 50.0,
    critical_threshold_pct = 0.0,
    successful_status_codes = ["2xx", "3xx"],
  } = payload || {};

  const rows = await sql.query(
    `INSERT INTO monitoring_slo_configs
     (service_name, availability_target, latency_target_ms, latency_compliance_pct, success_rate_target,
      evaluation_window_days, warning_threshold_pct, critical_threshold_pct, successful_status_codes, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
     ON CONFLICT (service_name) DO UPDATE SET
       availability_target = EXCLUDED.availability_target,
       latency_target_ms = EXCLUDED.latency_target_ms,
       latency_compliance_pct = EXCLUDED.latency_compliance_pct,
       success_rate_target = EXCLUDED.success_rate_target,
       evaluation_window_days = EXCLUDED.evaluation_window_days,
       warning_threshold_pct = EXCLUDED.warning_threshold_pct,
       critical_threshold_pct = EXCLUDED.critical_threshold_pct,
       successful_status_codes = EXCLUDED.successful_status_codes,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING *`,
    [
      service_name,
      Number(availability_target),
      Number(latency_target_ms),
      Number(latency_compliance_pct),
      Number(success_rate_target),
      Number(evaluation_window_days),
      Number(warning_threshold_pct),
      Number(critical_threshold_pct),
      JSON.stringify(successful_status_codes),
      actor,
    ]
  );
  return rows[0];
}

export async function evaluateMonitoringSlo(serviceName = "cha-bagan-backend") {
  await ensureMonitoringSchema();
  const configs = await sql.query(`SELECT * FROM monitoring_slo_configs WHERE service_name = $1 LIMIT 1`, [serviceName]);
  const cfg = configs[0] || (await upsertMonitoringSloConfig({ service_name: serviceName }));
  const snapshot = await getLiveApiMetricsSnapshot({ windowMs: 3600000 });

  const total = snapshot.total_requests;
  const failed5xx = snapshot.responses_5xx;
  const successful = Math.max(0, total - failed5xx);
  const availTarget = Number(cfg.availability_target);
  const latencyTargetMs = Number(cfg.latency_target_ms);
  const latencyCompTarget = Number(cfg.latency_compliance_pct);
  const windowDays = Number(cfg.evaluation_window_days);

  if (total === 0) {
    return {
      status: "INSUFFICIENT_DATA",
      config: cfg,
      sli: { availability_pct: null, latency_compliance_pct: null, success_rate_pct: null, total_requests: 0 },
      error_budget: {
        allowed_failure_pct: Number((100 - availTarget).toFixed(4)),
        allowed_downtime_minutes: Number(((windowDays * 24 * 60 * (100 - availTarget)) / 100).toFixed(2)),
        total_budget_requests: 0,
        consumed_failures: 0,
        remaining_budget_pct: 100,
        consumed_budget_pct: 0,
        burn_rate: 0,
      },
      evaluated_at: new Date().toISOString(),
    };
  }

  const availabilityPct = Number(((successful / total) * 100).toFixed(4));
  const withinLatency = (snapshot.recent_durations_ms || []).filter((d) => d <= latencyTargetMs).length;
  const latencyCompliancePct = Number(((withinLatency / total) * 100).toFixed(2));
  const allowedFailurePct = Number((100 - availTarget).toFixed(4));
  const allowedErrorRatio = Math.max(0.00001, (100 - availTarget) / 100);
  const actualErrorRatio = failed5xx / total;
  const burnRate = Number((actualErrorRatio / allowedErrorRatio).toFixed(2));

  const totalBudgetFailures = Math.max(1, total * allowedErrorRatio);
  const consumedBudgetPct = Number(Math.min(100, (failed5xx / totalBudgetFailures) * 100).toFixed(2));
  const remainingBudgetPct = Number((100 - consumedBudgetPct).toFixed(2));
  const allowedDowntimeMin = Number(((windowDays * 24 * 60 * (100 - availTarget)) / 100).toFixed(2));

  // R8 Alerting
  const budgetKey = `r8:budget:${serviceName}`;
  if (remainingBudgetPct <= Number(cfg.critical_threshold_pct)) {
    await upsertMonitoringAlert({
      dedup_key: budgetKey,
      service_name: serviceName,
      alert_type: "ERROR_BUDGET",
      severity: "CRITICAL",
      description: `Error budget exhausted (${remainingBudgetPct}% remaining, burn rate ${burnRate}x)`,
    });
  } else if (remainingBudgetPct <= Number(cfg.warning_threshold_pct)) {
    await upsertMonitoringAlert({
      dedup_key: budgetKey,
      service_name: serviceName,
      alert_type: "ERROR_BUDGET",
      severity: "WARNING",
      description: `Error budget warning (${remainingBudgetPct}% remaining <= ${cfg.warning_threshold_pct}%)`,
    });
  } else {
    await resolveAlertsByDedupKey(budgetKey);
  }

  const availKey = `r8:slo_breach:${serviceName}`;
  if (availabilityPct < availTarget) {
    await upsertMonitoringAlert({
      dedup_key: availKey,
      service_name: serviceName,
      alert_type: "SLO_BREACH",
      severity: "CRITICAL",
      description: `Availability ${availabilityPct}% below target ${availTarget}%`,
    });
  } else {
    await resolveAlertsByDedupKey(availKey);
  }

  const latKey = `r8:latency_breach:${serviceName}`;
  if (latencyCompliancePct < latencyCompTarget) {
    await upsertMonitoringAlert({
      dedup_key: latKey,
      service_name: serviceName,
      alert_type: "LATENCY_BREACH",
      severity: "WARNING",
      description: `Latency compliance ${latencyCompliancePct}% (<=${latencyTargetMs}ms) below target ${latencyCompTarget}%`,
    });
  } else {
    await resolveAlertsByDedupKey(latKey);
  }

  return {
    status: availabilityPct >= availTarget && latencyCompliancePct >= latencyCompTarget ? "COMPLIANT" : "BREACHING",
    config: cfg,
    sli: {
      availability_pct: availabilityPct,
      latency_compliance_pct: latencyCompliancePct,
      success_rate_pct: availabilityPct,
      total_requests: total,
      successful_requests: successful,
      failed_requests: failed5xx,
    },
    error_budget: {
      allowed_failure_pct: allowedFailurePct,
      allowed_downtime_minutes: allowedDowntimeMin,
      total_budget_requests: Number(totalBudgetFailures.toFixed(2)),
      consumed_failures: failed5xx,
      remaining_budget_pct: remainingBudgetPct,
      consumed_budget_pct: consumedBudgetPct,
      burn_rate: burnRate,
    },
    evaluated_at: new Date().toISOString(),
  };
}

export async function listMonitoringAlerts({ status = null } = {}) {
  await ensureMonitoringSchema();
  if (status && status !== "ALL") {
    return sql.query(`SELECT * FROM monitoring_alerts WHERE status = $1 ORDER BY created_at DESC LIMIT 100`, [status]);
  }
  return sql.query(`SELECT * FROM monitoring_alerts ORDER BY created_at DESC LIMIT 100`);
}

export async function acknowledgeMonitoringAlert(alertId, actor = "sre-operator") {
  await ensureMonitoringSchema();
  const rows = await sql.query(
    `UPDATE monitoring_alerts
     SET status = 'ACKNOWLEDGED', acknowledged_by = $1, acknowledged_at = NOW(), updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [actor, alertId]
  );
  if (rows[0]) alertEventBus.emit("alert", rows[0]);
  return rows[0] || null;
}

export async function queryDistributedTraces({ service = null, traceId = null, limit = 30 } = {}) {
  const jaegerUrl = process.env.JAEGER_URL || "http://localhost:16686";
  // Try Jaeger API first
  try {
    if (traceId) {
      const res = await fetch(`${jaegerUrl}/api/traces/${encodeURIComponent(traceId)}`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const json = await res.json();
        return { source: "jaeger", traces: json.data || [] };
      }
    } else {
      const svc = service || "cha-bagan-ops-ai-backend";
      const res = await fetch(`${jaegerUrl}/api/traces?service=${encodeURIComponent(svc)}&limit=${limit}`, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) {
        const json = await res.json();
        return { source: "jaeger", traces: json.data || [] };
      }
    }
  } catch {
    // Fallback to PostgreSQL trace_spans
  }

  const params = [];
  let where = "1=1";
  if (traceId) {
    params.push(traceId);
    where += ` AND trace_id = $${params.length}`;
  }
  if (service && service !== "ALL") {
    params.push(service);
    where += ` AND service_name = $${params.length}`;
  }
  params.push(Math.min(100, Number(limit) || 30));
  const spans = await sql.query(
    `SELECT * FROM trace_spans WHERE ${where} ORDER BY id DESC LIMIT $${params.length}`,
    params
  );

  // Group spans by trace_id
  const grouped = new Map();
  for (const sp of spans) {
    if (!grouped.has(sp.trace_id)) {
      grouped.set(sp.trace_id, {
        traceID: sp.trace_id,
        service_name: sp.service_name,
        spans: [],
        duration_ms: 0,
        status: "OK",
      });
    }
    const t = grouped.get(sp.trace_id);
    const dur = Number(sp.attributes?.duration_ms ?? sp.attributes?.["http.duration_ms"] ?? 0);
    t.duration_ms = Math.max(t.duration_ms, dur);
    if (String(sp.status_code || "").toUpperCase() === "ERROR") t.status = "ERROR";
    t.spans.push({
      spanID: sp.span_id,
      parentSpanID: sp.parent_span_id,
      operationName: sp.attributes?.operation || sp.attributes?.["http.route"] || sp.span_kind || "span",
      serviceName: sp.service_name,
      durationMs: dur,
      statusCode: sp.status_code,
      attributes: sp.attributes,
    });
  }

  return { source: "postgresql_trace_spans", traces: [...grouped.values()] };
}
