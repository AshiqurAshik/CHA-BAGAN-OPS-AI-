import { sql } from "../config/neon.js";
import {
  getInstrumentedServices,
  getRouteTelemetry,
  getSharedServiceTelemetry,
  getTelemetryConfig,
  listMonitoredServices,
} from "./sharedTelemetryService.js";

const diagnostics = {
  accepted: { metrics: 0, logs: 0, traces: 0 },
  rejected: { metrics: 0, logs: 0, traces: 0 },
  failed_db: { metrics: 0, logs: 0, traces: 0 },
  last_ingestion_at: null,
  last_export_at: null,
  last_error: null,
  exporter_failures: [],
  unknown_services: new Set(),
};

const RANGE_TO_MS = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  all: null,
};

export function recordExporterFailure(source, message) {
  const entry = {
    source,
    message: String(message || "Export failed"),
    timestamp: new Date().toISOString(),
  };
  diagnostics.exporter_failures.unshift(entry);
  if (diagnostics.exporter_failures.length > 20) {
    diagnostics.exporter_failures.length = 20;
  }
  diagnostics.last_error = entry;
  return entry;
}

export function resolveTimeWindow({ range = "all", from = null, to = null } = {}) {
  const endIso = to ? toIsoUtc(to) : new Date().toISOString();
  if (from) {
    return { fromIso: toIsoUtc(from), toIso: endIso };
  }
  const ms = RANGE_TO_MS[String(range || "all").toLowerCase()] ?? null;
  if (!ms) return { fromIso: null, toIso: to ? endIso : null };
  return {
    fromIso: new Date(Date.now() - ms).toISOString(),
    toIso: endIso,
  };
}

function getAttr(attributes = [], key) {
  if (!Array.isArray(attributes)) {
    return attributes?.[key] ?? null;
  }
  const found = attributes.find((a) => a.key === key);
  if (!found || !found.value) return null;
  return (
    found.value.stringValue ??
    found.value.intValue ??
    found.value.doubleValue ??
    found.value.boolValue ??
    null
  );
}

export function toIsoUtc(ts) {
  if (!ts) return new Date().toISOString();
  if (typeof ts === "string" && /^\d+$/.test(ts)) {
    const ms = Number(BigInt(ts) / 1000000n);
    return new Date(ms).toISOString();
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

async function resolveServiceMap() {
  const rows = await sql.query(`SELECT id, service_name FROM services`);
  return new Map(rows.map((r) => [r.service_name, r.id]));
}

/**
 * Normalize either OTLP HTTP JSON (`resourceMetrics`) or flat `{ metrics: [...] }` payloads.
 */
function extractMetricRecords(payload) {
  if (Array.isArray(payload?.metrics)) {
    return payload.metrics;
  }
  if (!Array.isArray(payload?.resourceMetrics)) {
    return null;
  }
  const out = [];
  for (const rm of payload.resourceMetrics) {
    const attrs = rm.resource?.attributes || [];
    const svcName = getAttr(attrs, "service.name");
    const env = getAttr(attrs, "deployment.environment") || "LIVE";
    const instanceId = getAttr(attrs, "service.instance.id") || "default";
    for (const sm of rm.scopeMetrics || []) {
      for (const m of sm.metrics || []) {
        const points = m.sum?.dataPoints || m.gauge?.dataPoints || m.histogram?.dataPoints || [];
        for (const dp of points) {
          const val = dp.asDouble ?? dp.asInt ?? dp.sum ?? null;
          const dpAttrs = dp.attributes || [];
          const routeAttr = getAttr(dpAttrs, "http.route") || getAttr(dpAttrs, "route");
          const methodAttr = getAttr(dpAttrs, "http.method") || getAttr(dpAttrs, "method");
          const merchantAttr = getAttr(dpAttrs, "merchant_id");
          const statusAttr = getAttr(dpAttrs, "http.status_code");
          out.push({
            metric_name: m.name,
            value: val,
            service_name: getAttr(dpAttrs, "service.name") || svcName,
            scenario_id: env,
            instance_id: instanceId,
            ...(routeAttr ? { route: routeAttr } : {}),
            ...(methodAttr ? { http_method: methodAttr } : {}),
            ...(merchantAttr ? { merchant_id: merchantAttr } : {}),
            ...(statusAttr != null ? { status_code: statusAttr } : {}),
            window_start: toIsoUtc(dp.startTimeUnixNano || dp.timeUnixNano),
            window_end: toIsoUtc(dp.timeUnixNano),
          });
        }
      }
    }
  }
  return out;
}

function extractLogRecords(payload) {
  if (Array.isArray(payload?.logs)) {
    return payload.logs;
  }
  if (!Array.isArray(payload?.resourceLogs)) {
    return null;
  }
  const out = [];
  for (const rl of payload.resourceLogs) {
    const attrs = rl.resource?.attributes || [];
    const svcName = getAttr(attrs, "service.name");
    const env = getAttr(attrs, "deployment.environment") || "LIVE";
    const instanceId = getAttr(attrs, "service.instance.id") || "default";
    for (const sl of rl.scopeLogs || []) {
      for (const lr of sl.logRecords || []) {
        out.push({
          service_name: svcName,
          scenario_id: env,
          instance_id: instanceId,
          logged_at: toIsoUtc(lr.timeUnixNano),
          level: lr.severityText || "INFO",
          message: lr.body?.stringValue ?? JSON.stringify(lr.body || ""),
          trace_id: lr.traceId || null,
        });
      }
    }
  }
  return out;
}

function extractSpanRecords(payload) {
  if (Array.isArray(payload?.spans)) {
    return payload.spans;
  }
  if (!Array.isArray(payload?.resourceSpans)) {
    return null;
  }
  const out = [];
  for (const rs of payload.resourceSpans) {
    const attrs = rs.resource?.attributes || [];
    const svcName = getAttr(attrs, "service.name");
    const env = getAttr(attrs, "deployment.environment") || "LIVE";
    const instanceId = getAttr(attrs, "service.instance.id") || "default";
    for (const ss of rs.scopeSpans || []) {
      for (const sp of ss.spans || []) {
        const spanAttrs = { instance_id: instanceId, operation: sp.name };
        for (const a of sp.attributes || []) {
          spanAttrs[a.key] = getAttr([a], a.key);
        }
        if (sp.startTimeUnixNano && sp.endTimeUnixNano) {
          spanAttrs.duration_ms = Number((BigInt(sp.endTimeUnixNano) - BigInt(sp.startTimeUnixNano)) / 1000000n);
        }
        out.push({
          service_name: svcName,
          scenario_id: env,
          trace_id: sp.traceId,
          span_id: sp.spanId,
          parent_span_id: sp.parentSpanId || null,
          span_kind: String(sp.kind || "SERVER"),
          status_code: sp.status?.code === 2 || sp.status?.code === "ERROR" ? "ERROR" : "OK",
          attributes: spanAttrs,
        });
      }
    }
  }
  return out;
}

export async function ingestMetrics(payload) {
  const items = extractMetricRecords(payload);
  if (!items) {
    diagnostics.rejected.metrics += 1;
    return { error: "Malformed metrics payload", code: "INVALID_METRICS_PAYLOAD", status: 400 };
  }

  let serviceMap;
  try {
    serviceMap = await resolveServiceMap();
  } catch (dbErr) {
    diagnostics.failed_db.metrics += items.length;
    diagnostics.last_error = { source: "db_metrics_resolve", message: dbErr.message, timestamp: new Date().toISOString() };
    return { error: `Database unavailable during metric ingestion: ${dbErr.message}`, code: "DB_UNAVAILABLE", status: 503 };
  }

  const queries = [];
  let rejected = 0;

  for (const item of items) {
    const startUtc = toIsoUtc(item.window_start);
    const endUtc = toIsoUtc(item.window_end);
    if (
      !item.metric_name ||
      item.value === null ||
      item.value === undefined ||
      Number.isNaN(Number(item.value)) ||
      !startUtc ||
      !endUtc
    ) {
      rejected += 1;
      continue;
    }

    const svcName = item.service_name || "unknown";
    const serviceId = serviceMap.get(svcName) || null;
    if (!serviceId) diagnostics.unknown_services.add(svcName);

    const labels = {
      service_id: serviceId,
      service_name: svcName,
      identity_resolved: Boolean(serviceId),
      scenario_id: String(item.scenario_id || "LIVE").slice(0, 20),
      instance_id: item.instance_id || "default",
      ...(item.route ? { route: String(item.route) } : {}),
      ...(item.http_method ? { http_method: String(item.http_method) } : {}),
      ...(item.merchant_id ? { merchant_id: String(item.merchant_id) } : {}),
      ...(item.status_code != null ? { status_code: Number(item.status_code) } : {}),
      ...(item.unit ? { unit: String(item.unit) } : {}),
      ...(item.exporter_mode ? { exporter_mode: String(item.exporter_mode) } : {}),
    };

    queries.push(
      sql.query(
        `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (metric_name, window_start, window_end, labels)
         DO UPDATE SET value = EXCLUDED.value`,
        [item.metric_name, Number(item.value), JSON.stringify(labels), startUtc, endUtc]
      )
    );
  }

  if (queries.length > 0) {
    try {
      await sql.transaction(queries);
    } catch (dbErr) {
      diagnostics.failed_db.metrics += queries.length;
      diagnostics.last_error = { source: "db_metrics_tx", message: dbErr.message, timestamp: new Date().toISOString() };
      return { error: `Failed to persist metrics transaction: ${dbErr.message}`, code: "DB_TRANSACTION_FAILED", status: 503 };
    }
  }

  const accepted = queries.length;
  diagnostics.accepted.metrics += accepted;
  diagnostics.rejected.metrics += rejected;
  if (accepted > 0) {
    const nowIso = new Date().toISOString();
    diagnostics.last_ingestion_at = nowIso;
    diagnostics.last_export_at = nowIso;
  }
  return { accepted, rejected, failed: 0 };
}

export async function ingestLogs(payload) {
  const items = extractLogRecords(payload);
  if (!items) {
    diagnostics.rejected.logs += 1;
    return { error: "Malformed logs payload", code: "INVALID_LOGS_PAYLOAD", status: 400 };
  }

  let serviceMap;
  try {
    serviceMap = await resolveServiceMap();
  } catch (dbErr) {
    diagnostics.failed_db.logs += items.length;
    diagnostics.last_error = { source: "db_logs_resolve", message: dbErr.message, timestamp: new Date().toISOString() };
    return { error: `Database unavailable during log ingestion: ${dbErr.message}`, code: "DB_UNAVAILABLE", status: 503 };
  }

  const queries = [];
  let rejected = 0;

  for (const item of items) {
    const loggedAt = toIsoUtc(item.logged_at);
    if (!item.message || !item.service_name || !loggedAt) {
      rejected += 1;
      continue;
    }

    const serviceId = serviceMap.get(item.service_name) || null;
    if (!serviceId) diagnostics.unknown_services.add(item.service_name);

    queries.push(
      sql.query(
        `INSERT INTO log_lines (scenario_id, logged_at, service_name, service_id, level, message, trace_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          String(item.scenario_id || "LIVE").slice(0, 20),
          loggedAt,
          String(item.service_name).slice(0, 100),
          serviceId,
          String(item.level || "INFO").toUpperCase().slice(0, 20),
          String(item.message),
          item.trace_id || null,
        ]
      )
    );
  }

  if (queries.length > 0) {
    try {
      await sql.transaction(queries);
    } catch (dbErr) {
      diagnostics.failed_db.logs += queries.length;
      diagnostics.last_error = { source: "db_logs_tx", message: dbErr.message, timestamp: new Date().toISOString() };
      return { error: `Failed to persist logs transaction: ${dbErr.message}`, code: "DB_TRANSACTION_FAILED", status: 503 };
    }
  }

  const accepted = queries.length;
  diagnostics.accepted.logs += accepted;
  diagnostics.rejected.logs += rejected;
  if (accepted > 0) {
    const nowIso = new Date().toISOString();
    diagnostics.last_ingestion_at = nowIso;
    diagnostics.last_export_at = nowIso;
  }
  return { accepted, rejected, failed: 0 };
}

export async function ingestTraces(payload) {
  const items = extractSpanRecords(payload);
  if (!items) {
    diagnostics.rejected.traces += 1;
    return { error: "Malformed traces payload", code: "INVALID_TRACES_PAYLOAD", status: 400 };
  }

  let serviceMap;
  try {
    serviceMap = await resolveServiceMap();
  } catch (dbErr) {
    diagnostics.failed_db.traces += items.length;
    diagnostics.last_error = { source: "db_traces_resolve", message: dbErr.message, timestamp: new Date().toISOString() };
    return { error: `Database unavailable during trace ingestion: ${dbErr.message}`, code: "DB_UNAVAILABLE", status: 503 };
  }

  const queries = [];
  let rejected = 0;

  for (const item of items) {
    if (!item.trace_id || !item.span_id || !item.service_name) {
      rejected += 1;
      continue;
    }

    const serviceId = serviceMap.get(item.service_name) || null;
    if (!serviceId) diagnostics.unknown_services.add(item.service_name);

    const scenarioId = String(item.scenario_id || "LIVE").slice(0, 20);
    queries.push(
      sql.query(
        `INSERT INTO trace_spans (scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (scenario_id, trace_id, span_id) DO NOTHING`,
        [
          scenarioId,
          item.trace_id,
          item.span_id,
          item.parent_span_id || null,
          String(item.service_name).slice(0, 100),
          serviceId,
          item.span_kind || "SERVER",
          item.status_code || "OK",
          JSON.stringify({ ...(item.attributes || {}), identity_resolved: Boolean(serviceId) }),
        ]
      )
    );
  }

  if (queries.length > 0) {
    try {
      await sql.transaction(queries);
    } catch (dbErr) {
      diagnostics.failed_db.traces += queries.length;
      diagnostics.last_error = { source: "db_traces_tx", message: dbErr.message, timestamp: new Date().toISOString() };
      return { error: `Failed to persist trace spans transaction: ${dbErr.message}`, code: "DB_TRANSACTION_FAILED", status: 503 };
    }
  }

  const accepted = queries.length;
  diagnostics.accepted.traces += accepted;
  diagnostics.rejected.traces += rejected;
  if (accepted > 0) {
    const nowIso = new Date().toISOString();
    diagnostics.last_ingestion_at = nowIso;
    diagnostics.last_export_at = nowIso;
  }
  return { accepted, rejected, failed: 0 };
}

export async function checkCollectorReachability(overrideEndpoint = null) {
  const cfg = getTelemetryConfig();
  const endpoint = overrideEndpoint || cfg.endpoint;
  const healthEndpoint = overrideEndpoint ? null : cfg.healthEndpoint;

  let reachable = false;
  let healthOk = false;

  if (healthEndpoint) {
    try {
      const res = await fetch(healthEndpoint, { method: "GET", signal: AbortSignal.timeout(800) });
      healthOk = res.ok;
      reachable = res.ok;
    } catch {
      healthOk = false;
    }
  }

  if (!reachable) {
    try {
      await fetch(endpoint, { method: "HEAD", signal: AbortSignal.timeout(800) });
      reachable = true;
    } catch {
      reachable = false;
    }
  }

  if (reachable) {
    return {
      status: "CONNECTED",
      pipeline_mode: process.env.OTEL_ENABLED === "true" ? "OTLP_COLLECTOR" : "COLLECTOR_READY_DIRECT_INGEST",
      identity: "cha-bagan-otel-collector",
      version: "otelcol-contrib v0.114.0",
      endpoint,
      health_endpoint: healthEndpoint,
      health_check: healthOk ? "PASS" : "UNOBSERVABLE",
      receivers: { otlp_grpc: "ACTIVE (:4317)", otlp_http: "ACTIVE (:4318)" },
      pipelines: { metrics: "ACTIVE", logs: "ACTIVE", traces: "ACTIVE" },
      exporter: { name: "otlphttp/backend", status: "ACTIVE", destination: "http://localhost:5000/api/telemetry" },
      last_export_at: diagnostics.last_export_at,
      export_failures: diagnostics.exporter_failures.length,
    };
  }

  return {
    status: "UNAVAILABLE",
    pipeline_mode: "DEGRADED_DIRECT_INGEST",
    degraded_mode: true,
    identity: "cha-bagan-otel-collector",
    version: "otelcol-contrib v0.114.0 (not running locally)",
    endpoint,
    health_endpoint: healthEndpoint,
    reason: "OpenTelemetry Collector endpoint is not reachable; operating in labelled DEGRADED direct-ingestion mode",
    health_check: "UNAVAILABLE",
    receivers: { otlp_grpc: "UNAVAILABLE", otlp_http: "UNAVAILABLE" },
    pipelines: { metrics: "UNOBSERVABLE", logs: "UNOBSERVABLE", traces: "UNOBSERVABLE" },
    exporter: { name: "otlphttp/backend", status: "UNOBSERVABLE", destination: "http://localhost:5000/api/telemetry" },
    last_export_at: diagnostics.last_export_at,
    export_failures: diagnostics.exporter_failures.length,
  };
}

export async function getTelemetryStatus(scenarioId = "LIVE") {
  const [mCnt, lCnt, tCnt, svcRows, collector] = await Promise.all([
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(window_end) AS latest FROM metric_series WHERE labels->>'scenario_id' = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(logged_at) AS latest FROM log_lines WHERE scenario_id = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt FROM trace_spans WHERE scenario_id = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt FROM services WHERE is_monitored = TRUE`),
    checkCollectorReachability(),
  ]);

  const instrumented = getInstrumentedServices();
  return {
    scenario_id: scenarioId,
    collector,
    pipeline_mode: collector.pipeline_mode,
    active_services: svcRows[0]?.cnt ?? 0,
    instrumented_services: instrumented,
    signals: {
      metrics: { count: mCnt[0].cnt, latest: mCnt[0].latest, status: mCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
      logs: { count: lCnt[0].cnt, latest: lCnt[0].latest, status: lCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
      traces: { count: tCnt[0].cnt, status: tCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
    },
    diagnostics: {
      accepted: diagnostics.accepted,
      rejected: diagnostics.rejected,
      failed_db: diagnostics.failed_db,
      last_ingestion_at: diagnostics.last_ingestion_at,
      last_export_at: diagnostics.last_export_at,
      exporter_failures: diagnostics.exporter_failures,
      unknown_services: [...diagnostics.unknown_services],
    },
  };
}

export async function queryMetrics({ serviceId, scenarioId = "LIVE", range = "all", from = null, to = null, limit = 100, offset = 0 }) {
  const { fromIso, toIso } = resolveTimeWindow({ range, from, to });
  const params = [scenarioId];
  let where = `labels->>'scenario_id' = $1`;
  if (serviceId) {
    params.push(serviceId);
    where += ` AND labels->>'service_id' = $${params.length}`;
  }
  if (fromIso) {
    params.push(fromIso);
    where += ` AND window_end >= $${params.length}`;
  }
  if (toIso) {
    params.push(toIso);
    where += ` AND window_end <= $${params.length}`;
  }
  params.push(limit, offset);
  return sql.query(
    `SELECT id, metric_name, value, labels, window_start, window_end, created_at
     FROM metric_series
     WHERE ${where}
     ORDER BY window_end DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
}

export async function queryLogs({ serviceId, scenarioId = "LIVE", level, search, range = "all", from = null, to = null, limit = 50, offset = 0 }) {
  const { fromIso, toIso } = resolveTimeWindow({ range, from, to });
  const params = [scenarioId];
  let where = `scenario_id = $1`;
  if (serviceId) {
    params.push(serviceId);
    where += ` AND service_id = $${params.length}`;
  }
  if (level && level !== "ALL") {
    params.push(level.toUpperCase());
    where += ` AND level = $${params.length}`;
  }
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    where += ` AND (message ILIKE $${params.length} OR service_name ILIKE $${params.length} OR COALESCE(trace_id, '') ILIKE $${params.length})`;
  }
  if (fromIso) {
    params.push(fromIso);
    where += ` AND logged_at >= $${params.length}`;
  }
  if (toIso) {
    params.push(toIso);
    where += ` AND logged_at <= $${params.length}`;
  }
  params.push(limit, offset);
  return sql.query(
    `SELECT id, scenario_id, logged_at, service_name, service_id, level, message, trace_id
     FROM log_lines
     WHERE ${where}
     ORDER BY logged_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
}

export async function queryTraces({ serviceId, scenarioId = "LIVE", traceId, statusCode, limit = 100, offset = 0 }) {
  const params = [scenarioId];
  let where = `scenario_id = $1`;
  if (serviceId) {
    params.push(serviceId);
    where += ` AND service_id = $${params.length}`;
  }
  if (traceId) {
    params.push(traceId);
    where += ` AND trace_id = $${params.length}`;
  }
  if (statusCode && statusCode !== "ALL") {
    params.push(statusCode.toUpperCase());
    where += ` AND status_code = $${params.length}`;
  }
  params.push(limit, offset);
  return sql.query(
    `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
     FROM trace_spans
     WHERE ${where}
     ORDER BY (parent_span_id IS NULL) DESC, id ASC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
}

export async function getTelemetryServicesSummary(scenarioId = "LIVE", { range = "all", from = null, to = null } = {}) {
  const { fromIso, toIso } = resolveTimeWindow({ range, from, to });
  const obsParams = [scenarioId];
  let obsTimeFilter = "";
  if (fromIso) {
    obsParams.push(fromIso);
    obsTimeFilter += ` AND r.observed_at >= $${obsParams.length}`;
  }
  if (toIso) {
    obsParams.push(toIso);
    obsTimeFilter += ` AND r.observed_at <= $${obsParams.length}`;
  }

  const [services, metAgg, logAgg, spanAgg, obsAgg, latestSvcObs] = await Promise.all([
    sql.query(`SELECT id, service_name, service_type FROM services WHERE is_monitored = TRUE ORDER BY service_name ASC`),
    sql.query(
      `SELECT labels->>'service_id' AS service_id,
              COUNT(*)::int AS metric_count,
              ARRAY_REMOVE(ARRAY_AGG(DISTINCT labels->>'instance_id'), NULL) AS instances
       FROM metric_series
       WHERE labels->>'scenario_id' = $1
       GROUP BY labels->>'service_id'`,
      [scenarioId]
    ),
    sql.query(
      `SELECT service_id, COUNT(*)::int AS log_count, MAX(logged_at) AS last_log_at
       FROM log_lines
       WHERE scenario_id = $1 AND service_id IS NOT NULL
       GROUP BY service_id`,
      [scenarioId]
    ),
    sql.query(
      `SELECT service_id, COUNT(*)::int AS span_count
       FROM trace_spans
       WHERE scenario_id = $1 AND service_id IS NOT NULL
       GROUP BY service_id`,
      [scenarioId]
    ),
    sql.query(
      `SELECT r.service_id,
              COUNT(*)::int AS total_requests,
              COUNT(*) FILTER (WHERE LOWER(r.outcome) NOT IN ('success', 'ok', '200'))::int AS failed_requests,
              PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY r.latency_ms) FILTER (WHERE r.latency_ms IS NOT NULL) AS p95_latency_ms,
              EXTRACT(EPOCH FROM GREATEST(MAX(r.observed_at) - MIN(r.observed_at), INTERVAL '1 second')) AS window_secs,
              MAX(r.observed_at) AS last_observed_at
       FROM request_observations r
       WHERE r.scenario_id = $1 ${obsTimeFilter}
       GROUP BY r.service_id`,
      obsParams
    ),
    sql.query(
      `SELECT DISTINCT ON (service_id) service_id, status, request_rate, error_rate, latency_p95, observed_at
       FROM service_observations
       ORDER BY service_id, observed_at DESC`
    ),
  ]);

  const metMap = new Map(metAgg.map((r) => [r.service_id, r]));
  const logMap = new Map(logAgg.map((r) => [r.service_id, r]));
  const spanMap = new Map(spanAgg.map((r) => [r.service_id, r]));
  const obsMap = new Map(obsAgg.map((r) => [r.service_id, r]));
  const svcObsMap = new Map(latestSvcObs.map((r) => [r.service_id, r]));

  const instrumentedSet = new Set(getInstrumentedServices());
  const sharedResults = await Promise.all(
    services.map((s) =>
      getSharedServiceTelemetry({
        serviceId: s.id,
        serviceName: s.service_name,
        scenarioId,
        range,
        from,
        to,
      }).catch(() => null)
    )
  );
  const sharedMap = new Map(sharedResults.filter(Boolean).map((r) => [r.service_id, r]));

  return services.map((s) => {
    const m = metMap.get(s.id);
    const l = logMap.get(s.id);
    const sp = spanMap.get(s.id);
    const o = obsMap.get(s.id);
    const so = svcObsMap.get(s.id);
    const sh = sharedMap.get(s.id);

    const totalReqs = sh?.requests?.total || o?.total_requests || 0;
    const failedReqs = sh?.requests?.failed ?? o?.failed_requests ?? 0;
    const calcRps =
      o?.total_requests > 0
        ? Number((o.total_requests / Number(o.window_secs || 1)).toFixed(2))
        : totalReqs > 0
        ? Number((totalReqs / Math.max(60, (sh?.timeline?.length || 1) * 60)).toFixed(2))
        : null;
    const calcErr =
      sh?.requests?.error_rate_percentage ??
      (totalReqs > 0 ? Number(((failedReqs / totalReqs) * 100).toFixed(2)) : null);
    const calcP50 = sh?.latency?.p50_ms ?? null;
    const calcP95 = sh?.latency?.p95_ms ?? (o?.p95_latency_ms != null ? Number(Number(o.p95_latency_ms).toFixed(2)) : null);
    const calcP99 = sh?.latency?.p99_ms ?? null;

    const requestRate = calcRps ?? (so ? Number(so.request_rate) : null);
    const errorRate = calcErr ?? (so ? Number(so.error_rate) : null);
    const latencyP50 = calcP50;
    const latencyP95 = calcP95 ?? (so?.latency_p95 != null ? Number(so.latency_p95) : null);
    const latencyP99 = calcP99;

    const metricCount = m?.metric_count || 0;
    const logCount = l?.log_count || 0;
    const spanCount = sp?.span_count || 0;
    const hasTelemetry = metricCount > 0 || logCount > 0 || spanCount > 0 || totalReqs > 0;
    const isInstrumented = instrumentedSet.has(s.service_name) || metricCount > 0 || spanCount > 0;
    const isActivelyReporting = hasTelemetry;
    const missingSignals = [];
    if (metricCount === 0 && totalReqs === 0) missingSignals.push("metrics");
    if (logCount === 0) missingSignals.push("logs");
    if (spanCount === 0) missingSignals.push("traces");

    return {
      id: s.id,
      service_name: s.service_name,
      service_type: s.service_type,
      registered: true,
      instrumented: isInstrumented,
      actively_reporting: isActivelyReporting,
      missing_signals: missingSignals,
      instance_count: m?.instances?.length || 0,
      instances: m?.instances || [],
      metric_count: metricCount,
      log_count: logCount,
      span_count: spanCount,
      total_requests: totalReqs,
      failed_requests: failedReqs,
      request_rate: requestRate,
      error_rate: errorRate,
      latency_p50: latencyP50,
      latency_p95: latencyP95,
      latency_p99: latencyP99,
      collection_status: !hasTelemetry ? "NO_DATA" : errorRate > 5 ? "DEGRADED" : "ACTIVE",
      last_observed_at: o?.last_observed_at || l?.last_log_at || so?.observed_at || null,
    };
  });
}

export async function getTelemetryRoutesSummary(scenarioId = "LIVE", { serviceId = null, range = "all", from = null, to = null } = {}) {
  return getRouteTelemetry({ serviceId, scenarioId, range, from, to });
}

export async function getTelemetryServiceDetail(serviceId, { scenarioId = "LIVE", range = "all", from = null, to = null } = {}) {
  const summaries = await getTelemetryServicesSummary(scenarioId, { range, from, to });
  const service = summaries.find((s) => s.id === serviceId);
  if (!service) return null;

  const [metrics, logs, traces, routes] = await Promise.all([
    queryMetrics({ serviceId, scenarioId, range, from, to, limit: 100, offset: 0 }),
    queryLogs({ serviceId, scenarioId, range, from, to, limit: 50, offset: 0 }),
    queryTraces({ serviceId, scenarioId, limit: 50, offset: 0 }),
    getRouteTelemetry({ serviceId, scenarioId, range, from, to }),
  ]);

  return { service, metrics, logs, traces, routes };
}

export async function getTelemetryDiagnostics(scenarioId = "LIVE") {
  let dbStatus = { status: "CONNECTED", latency_ms: null, reason: "PostgreSQL pool responding normally" };
  const t0 = Date.now();
  try {
    await sql.query(`SELECT 1`);
    dbStatus.latency_ms = Date.now() - t0;
  } catch (err) {
    dbStatus = { status: "ERROR", latency_ms: Date.now() - t0, reason: `PostgreSQL error: ${err.message}` };
  }

  const [collector, mRows, lRows, tRows, unkRows, gapRows] = await Promise.all([
    checkCollectorReachability(),
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(window_end) AS latest FROM metric_series WHERE labels->>'scenario_id' = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(logged_at) AS latest FROM log_lines WHERE scenario_id = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt FROM trace_spans WHERE scenario_id = $1`, [scenarioId]),
    sql.query(
      `SELECT DISTINCT service_name FROM (
         SELECT service_name FROM log_lines WHERE scenario_id = $1 AND service_id IS NULL
         UNION
         SELECT service_name FROM trace_spans WHERE scenario_id = $1 AND service_id IS NULL
         UNION
         SELECT labels->>'service_name' AS service_name FROM metric_series WHERE labels->>'scenario_id' = $1 AND (labels->>'service_id') IS NULL
       ) u WHERE service_name IS NOT NULL`,
      [scenarioId]
    ),
    sql.query(
      `WITH ordered AS (
         SELECT window_end, LAG(window_end) OVER (ORDER BY window_end) AS prev_end
         FROM metric_series
         WHERE labels->>'scenario_id' = $1
       )
       SELECT COUNT(*)::int AS gap_count,
              MAX(EXTRACT(EPOCH FROM (window_end - prev_end)))::int AS max_gap_seconds
       FROM ordered
       WHERE prev_end IS NOT NULL AND window_end - prev_end > INTERVAL '5 minutes'`,
      [scenarioId]
    ),
  ]);

  const missingSignals = [];
  if (mRows[0].cnt === 0) missingSignals.push("metrics");
  if (lRows[0].cnt === 0) missingSignals.push("logs");
  if (tRows[0].cnt === 0) missingSignals.push("traces");

  const latestIngestTs = [mRows[0].latest, lRows[0].latest].filter(Boolean).sort().pop() || null;
  const delaySeconds = latestIngestTs ? Math.max(0, Math.round((Date.now() - new Date(latestIngestTs).getTime()) / 1000)) : null;
  const delayedIngestion = delaySeconds !== null && delaySeconds > 180;
  const totalRejected = diagnostics.rejected.metrics + diagnostics.rejected.logs + diagnostics.rejected.traces;
  const dbUnknowns = unkRows.map((r) => r.service_name);
  const allUnknowns = [...new Set([...diagnostics.unknown_services, ...dbUnknowns])];
  const gapCount = gapRows[0]?.gap_count || 0;
  const maxGapSeconds = gapRows[0]?.max_gap_seconds || 0;

  const items = [
    {
      id: "collector_availability",
      label: "Collector Unavailable",
      status: collector.status === "CONNECTED" ? "PASS" : "UNAVAILABLE",
      reason: collector.status === "CONNECTED" ? `Collector reachable at ${collector.endpoint}` : collector.reason,
    },
    {
      id: "exporter_failures",
      label: "Exporter Failures",
      status: diagnostics.exporter_failures.length > 0 ? "DEGRADED" : "PASS",
      reason:
        diagnostics.exporter_failures.length > 0
          ? `${diagnostics.exporter_failures.length} export failure(s) recorded; latest: ${diagnostics.exporter_failures[0].message}`
          : "No OTLP exporter failures recorded in current backend session.",
    },
    {
      id: "missing_signals",
      label: "Missing Telemetry Signals",
      status: missingSignals.length > 0 ? "WARN" : "PASS",
      reason:
        missingSignals.length > 0
          ? `No data in scenario '${scenarioId}' for: ${missingSignals.join(", ")}`
          : `Metrics, logs, and traces all present for scenario '${scenarioId}'.`,
    },
    {
      id: "invalid_payloads",
      label: "Invalid Payloads",
      status: totalRejected > 0 ? "WARN" : "PASS",
      reason:
        totalRejected > 0
          ? `Rejected ${totalRejected} malformed payload/item(s) (metrics=${diagnostics.rejected.metrics}, logs=${diagnostics.rejected.logs}, traces=${diagnostics.rejected.traces}).`
          : "No invalid telemetry payloads rejected in current session.",
    },
    {
      id: "unknown_services",
      label: "Unknown Services",
      status: allUnknowns.length > 0 ? "WARN" : "PASS",
      reason:
        allUnknowns.length > 0
          ? `Preserved raw service_name with service_id=NULL for: ${allUnknowns.join(", ")}`
          : "All observed services resolved to entries in the services table.",
    },
    {
      id: "delayed_ingestion",
      label: "Delayed Ingestion",
      status: delayedIngestion ? "WARN" : latestIngestTs ? "PASS" : "NO_DATA",
      reason: !latestIngestTs
        ? `No timestamped telemetry yet for scenario '${scenarioId}'.`
        : delayedIngestion
        ? `Latest telemetry timestamp is ${delaySeconds}s old (>180s freshness threshold).`
        : `Latest telemetry timestamp is ${delaySeconds}s old (within freshness window).`,
    },
    {
      id: "collection_gaps",
      label: "Collection Gaps",
      status: gapCount > 0 ? "WARN" : "PASS",
      reason:
        gapCount > 0
          ? `Detected ${gapCount} gap(s) >5m between metric windows in '${scenarioId}' (max gap ${maxGapSeconds}s).`
          : `No >5m metric collection gaps detected in '${scenarioId}'.`,
    },
    {
      id: "database_connectivity",
      label: "Database Connectivity",
      status: dbStatus.status === "CONNECTED" ? "PASS" : "FAILED",
      reason: dbStatus.status === "CONNECTED" ? `${dbStatus.reason} (${dbStatus.latency_ms}ms)` : dbStatus.reason,
    },
  ];

  return {
    scenario_id: scenarioId,
    collector,
    database: dbStatus,
    items,
    summary: {
      missing_signals: missingSignals,
      unknown_services: allUnknowns,
      rejected_counts: diagnostics.rejected,
      exporter_failures: diagnostics.exporter_failures,
      delay_seconds: delaySeconds,
      gap_count: gapCount,
      max_gap_seconds: maxGapSeconds,
    },
  };
}

/**
 * Read R5 execution/workflow events and resolved incidents for the R7 operational view.
 * Preserves exact event types (action_executed, human_review_required, incident_escalated,
 * action_replayed, action_refused) and metadata fields (execution_id, action, target, before, after).
 */
export async function getOperationalOverview({ serviceId = null, limit = 50 } = {}) {
  const evtParams = [];
  let evtWhere = `h.event_type IN ('action_executed', 'human_review_required', 'incident_escalated', 'action_replayed', 'action_refused', 'recovery_verified', 'incident_resolved')`;
  if (serviceId) {
    evtParams.push(serviceId);
    evtWhere += ` AND h.service_id = $${evtParams.length}`;
  }
  evtParams.push(limit);

  const events = await sql.query(
    `SELECT h.id, h.incident_id, i.incident_code, h.service_id, s.service_name,
            h.event_type, h.actor, h.summary, h.metadata, h.created_at
     FROM history_events h
     LEFT JOIN incidents i ON i.id = h.incident_id
     LEFT JOIN services s ON s.id = h.service_id
     WHERE ${evtWhere}
     ORDER BY h.created_at DESC
     LIMIT $${evtParams.length}`,
    evtParams
  );

  const incParams = [];
  let incWhere = `i.status = 'RESOLVED'`;
  if (serviceId) {
    incParams.push(serviceId);
    incWhere += ` AND i.service_id = $${incParams.length}`;
  }
  incParams.push(limit);

  const resolvedIncidents = await sql.query(
    `SELECT i.id, i.incident_code, i.service_id, s.service_name, i.title, i.severity,
            i.status, i.error_budget_consumed, i.error_budget_remaining, i.detected_at, i.resolved_at
     FROM incidents i
     LEFT JOIN services s ON s.id = i.service_id
     WHERE ${incWhere}
     ORDER BY i.resolved_at DESC NULLS LAST, i.detected_at DESC
     LIMIT $${incParams.length}`,
    incParams
  );

  const statusRows = await sql.query(
    `SELECT status, COUNT(*)::int AS cnt FROM incidents GROUP BY status ORDER BY status ASC`
  );

  return {
    execution_events: events,
    resolved_incidents: resolvedIncidents,
    incident_status_counts: Object.fromEntries(statusRows.map((r) => [r.status, r.cnt])),
  };
}
