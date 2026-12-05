import os from "node:os";
import { performance } from "node:perf_hooks";
import client from "prom-client";
import { getActiveOtelContext } from "../config/otel.js";

const register = new client.Registry();
client.collectDefaultMetrics({ register, prefix: "chabagan_node_" });

const httpRequestsTotal = new client.Counter({
  name: "chabagan_http_requests_total",
  help: "Total HTTP API requests handled by CHA-BAGAN OPS AI backend",
  labelNames: ["method", "route", "status_code", "status_class", "service"],
  registers: [register],
});

const httpRequestDuration = new client.Histogram({
  name: "chabagan_http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route", "status_class", "service"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

const httpActiveRequests = new client.Gauge({
  name: "chabagan_http_active_requests",
  help: "Current number of active in-flight HTTP requests",
  registers: [register],
});

const dbQueryDuration = new client.Histogram({
  name: "chabagan_db_query_duration_seconds",
  help: "PostgreSQL query duration in seconds",
  labelNames: ["operation"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register],
});

const dbErrorsTotal = new client.Counter({
  name: "chabagan_db_errors_total",
  help: "Total PostgreSQL errors observed",
  registers: [register],
});

const dbConnectionStatus = new client.Gauge({
  name: "chabagan_db_connection_status",
  help: "PostgreSQL connection status (1 = connected, 0 = disconnected)",
  registers: [register],
});

// In-process rolling window for real-time RPS, latency quantiles, and history points
const recentRequests = [];
const historySeries = [];
let prevElu = performance.eventLoopUtilization();
let prevCpu = process.cpuUsage();
let prevHr = process.hrtime.bigint();

export function recordDbMetric({ durationSec = 0, ok = true, operation = "query" } = {}) {
  dbConnectionStatus.set(ok ? 1 : 0);
  if (durationSec >= 0) dbQueryDuration.observe({ operation }, durationSec);
  if (!ok) dbErrorsTotal.inc();
}

export function createMonitoringMetricsMiddleware(loggerFn = null) {
  return (req, res, next) => {
    // Do not self-pollute RPS/latency with Prometheus scrape endpoint
    if (req.path === "/api/monitoring/metrics/prometheus") {
      return next();
    }

    const startHr = process.hrtime.bigint();
    httpActiveRequests.inc();

    res.on("finish", () => {
      httpActiveRequests.dec();
      const durationSec = Number(process.hrtime.bigint() - startHr) / 1e9;
      const durationMs = durationSec * 1000;
      const statusCode = res.statusCode || 200;
      const statusClass = `${Math.floor(statusCode / 100)}xx`;
      const route = req.route?.path || req.baseUrl || req.path || "unknown";
      const service = String(req.headers["x-service-name"] || "cha-bagan-backend");

      httpRequestsTotal.inc({
        method: req.method,
        route,
        status_code: String(statusCode),
        status_class: statusClass,
        service,
      });
      httpRequestDuration.observe(
        { method: req.method, route, status_class: statusClass, service },
        durationSec
      );

      const ts = Date.now();
      recentRequests.push({
        ts,
        durationMs,
        statusCode,
        statusClass,
        service,
        route,
        method: req.method,
      });
      if (recentRequests.length > 5000) recentRequests.shift();

      if (loggerFn) {
        const otelCtx = getActiveOtelContext();
        loggerFn({
          level: statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info",
          service,
          message: `${req.method} ${req.originalUrl || req.url} -> ${statusCode} (${durationMs.toFixed(1)}ms)`,
          request_id: req.headers["x-request-id"] || null,
          trace_id: otelCtx?.traceId || null,
        });
      }
    });

    next();
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export async function getPrometheusMetricsText() {
  return register.metrics();
}

export function getMetricsRegistryContentType() {
  return register.contentType;
}

export function getRuntimeInfrastructureStats() {
  const nowHr = process.hrtime.bigint();
  const elapsedUs = Number(nowHr - prevHr) / 1000;
  const cpuDelta = process.cpuUsage(prevCpu);
  prevCpu = process.cpuUsage();
  prevHr = nowHr;

  const processCpuPct =
    elapsedUs > 0
      ? Number((((cpuDelta.user + cpuDelta.system) / elapsedUs) * 100 / Math.max(1, os.cpus().length)).toFixed(2))
      : 0;

  const elu = performance.eventLoopUtilization(prevElu);
  prevElu = performance.eventLoopUtilization();

  const mem = process.memoryUsage();
  const totalHostMem = os.totalmem();
  const freeHostMem = os.freemem();
  const usedHostMem = totalHostMem - freeHostMem;
  const loadAvg = os.loadavg();

  return {
    host: {
      platform: os.platform(),
      cpus: os.cpus().length,
      load_avg_1m: Number(loadAvg[0].toFixed(2)),
      cpu_estimate_pct: Number(Math.min(100, (loadAvg[0] / Math.max(1, os.cpus().length)) * 100).toFixed(2)),
      memory_total_mb: Math.round(totalHostMem / 1048576),
      memory_used_mb: Math.round(usedHostMem / 1048576),
      memory_used_pct: Number(((usedHostMem / Math.max(1, totalHostMem)) * 100).toFixed(2)),
      uptime_seconds: Math.round(os.uptime()),
      note: os.platform() === "win32" ? "Windows host metrics via Node.js os module; container metrics via Docker/Prometheus" : "Host metrics via Node.js os module",
    },
    process: {
      pid: process.pid,
      node_version: process.version,
      cpu_usage_pct: processCpuPct,
      rss_mb: Number((mem.rss / 1048576).toFixed(2)),
      heap_used_mb: Number((mem.heapUsed / 1048576).toFixed(2)),
      heap_total_mb: Number((mem.heapTotal / 1048576).toFixed(2)),
      event_loop_utilization_pct: Number(((elu.utilization || 0) * 100).toFixed(2)),
      uptime_seconds: Math.round(process.uptime()),
    },
  };
}

export async function getLiveApiMetricsSnapshot({ windowMs = 60000, service = null } = {}) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const windowReqs = recentRequests.filter((r) => r.ts >= cutoff && (!service || r.service === service));
  const allReqs = service ? recentRequests.filter((r) => r.service === service) : recentRequests;

  const durations = allReqs.map((r) => r.durationMs).sort((a, b) => a - b);
  const total = allReqs.length;
  const count2xx = allReqs.filter((r) => r.statusClass === "2xx").length;
  const count4xx = allReqs.filter((r) => r.statusClass === "4xx").length;
  const count5xx = allReqs.filter((r) => r.statusClass === "5xx").length;
  const avgMs = total > 0 ? Number((allReqs.reduce((s, r) => s + r.durationMs, 0) / total).toFixed(2)) : 0;
  const rps = Number((windowReqs.length / Math.max(1, windowMs / 1000)).toFixed(2));
  const errorRatePct = total > 0 ? Number(((count5xx / total) * 100).toFixed(3)) : 0;

  const activeMetric = await httpActiveRequests.get();
  const activeRequests = activeMetric?.values?.[0]?.value ?? 0;

  const infra = getRuntimeInfrastructureStats();
  const point = {
    timestamp: new Date(now).toISOString(),
    rps,
    avg_latency_ms: avgMs,
    p95_latency_ms: percentile(durations, 95),
    p99_latency_ms: percentile(durations, 99),
    error_rate_pct: errorRatePct,
    cpu_pct: infra.process.cpu_usage_pct,
    memory_mb: infra.process.heap_used_mb,
  };
  if (historySeries.length === 0 || now - new Date(historySeries[historySeries.length - 1].timestamp).getTime() >= 2000) {
    historySeries.push(point);
    if (historySeries.length > 180) historySeries.shift();
  }

  return {
    total_requests: total,
    requests_per_second: rps,
    active_requests: activeRequests,
    avg_response_time_ms: avgMs,
    p95_latency_ms: point.p95_latency_ms,
    p99_latency_ms: point.p99_latency_ms,
    responses_2xx: count2xx,
    responses_4xx: count4xx,
    responses_5xx: count5xx,
    error_rate_pct: errorRatePct,
    infrastructure: infra,
    recent_durations_ms: durations,
    collected_at: new Date(now).toISOString(),
  };
}

export function getMetricsHistory({ limit = 60 } = {}) {
  return historySeries.slice(-Math.max(1, Math.min(180, Number(limit) || 60)));
}
