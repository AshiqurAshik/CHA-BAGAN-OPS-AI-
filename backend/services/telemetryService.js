import { sql } from "../config/neon.js";

const diagnostics = {
  accepted: { metrics: 0, logs: 0, traces: 0 },
  rejected: { metrics: 0, logs: 0, traces: 0 },
  last_ingestion_at: null,
  last_error: null,
  unknown_services: new Set(),
};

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

function toIsoUtc(ts) {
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
          out.push({
            metric_name: m.name,
            value: val,
            service_name: svcName,
            scenario_id: env,
            instance_id: instanceId,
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
    for (const sl of rl.scopeLogs || []) {
      for (const lr of sl.logRecords || []) {
        out.push({
          service_name: svcName,
          scenario_id: env,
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
    return { error: "Malformed metrics payload", status: 400 };
  }

  const serviceMap = await resolveServiceMap();
  let accepted = 0;
  let rejected = 0;

  for (const item of items) {
    const startUtc = toIsoUtc(item.window_start);
    const endUtc = toIsoUtc(item.window_end);
    if (!item.metric_name || item.value === null || item.value === undefined || Number.isNaN(Number(item.value)) || !startUtc || !endUtc) {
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
      scenario_id: item.scenario_id || "LIVE",
      instance_id: item.instance_id || "default",
    };

    await sql.query(
      `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (metric_name, window_start, window_end, labels)
       DO UPDATE SET value = EXCLUDED.value`,
      [item.metric_name, Number(item.value), JSON.stringify(labels), startUtc, endUtc]
    );
    accepted += 1;
  }

  diagnostics.accepted.metrics += accepted;
  diagnostics.rejected.metrics += rejected;
  if (accepted > 0) diagnostics.last_ingestion_at = new Date().toISOString();
  return { accepted, rejected, failed: 0 };
}

export async function ingestLogs(payload) {
  const items = extractLogRecords(payload);
  if (!items) {
    diagnostics.rejected.logs += 1;
    return { error: "Malformed logs payload", status: 400 };
  }

  const serviceMap = await resolveServiceMap();
  let accepted = 0;
  let rejected = 0;

  for (const item of items) {
    const loggedAt = toIsoUtc(item.logged_at);
    if (!item.message || !item.service_name || !loggedAt) {
      rejected += 1;
      continue;
    }

    const serviceId = serviceMap.get(item.service_name) || null;
    if (!serviceId) diagnostics.unknown_services.add(item.service_name);

    await sql.query(
      `INSERT INTO log_lines (scenario_id, logged_at, service_name, service_id, level, message, trace_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [item.scenario_id || "LIVE", loggedAt, item.service_name, serviceId, String(item.level || "INFO").toUpperCase(), String(item.message), item.trace_id || null]
    );
    accepted += 1;
  }

  diagnostics.accepted.logs += accepted;
  diagnostics.rejected.logs += rejected;
  if (accepted > 0) diagnostics.last_ingestion_at = new Date().toISOString();
  return { accepted, rejected, failed: 0 };
}

export async function ingestTraces(payload) {
  const items = extractSpanRecords(payload);
  if (!items) {
    diagnostics.rejected.traces += 1;
    return { error: "Malformed traces payload", status: 400 };
  }

  const serviceMap = await resolveServiceMap();
  let accepted = 0;
  let rejected = 0;

  for (const item of items) {
    if (!item.trace_id || !item.span_id || !item.service_name) {
      rejected += 1;
      continue;
    }

    const serviceId = serviceMap.get(item.service_name) || null;
    if (!serviceId) diagnostics.unknown_services.add(item.service_name);

    const scenarioId = item.scenario_id || "LIVE";
    const existing = await sql.query(
      `SELECT id FROM trace_spans WHERE scenario_id = $1 AND trace_id = $2 AND span_id = $3 LIMIT 1`,
      [scenarioId, item.trace_id, item.span_id]
    );
    if (existing.length > 0) {
      accepted += 1;
      continue;
    }

    await sql.query(
      `INSERT INTO trace_spans (scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        scenarioId,
        item.trace_id,
        item.span_id,
        item.parent_span_id || null,
        item.service_name,
        serviceId,
        item.span_kind || "SERVER",
        item.status_code || "OK",
        JSON.stringify({ ...(item.attributes || {}), identity_resolved: Boolean(serviceId) }),
      ]
    );
    accepted += 1;
  }

  diagnostics.accepted.traces += accepted;
  diagnostics.rejected.traces += rejected;
  if (accepted > 0) diagnostics.last_ingestion_at = new Date().toISOString();
  return { accepted, rejected, failed: 0 };
}

export async function checkCollectorReachability() {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318";
  try {
    await fetch(endpoint, { method: "HEAD", signal: AbortSignal.timeout(1200) });
    return { status: "CONNECTED", endpoint };
  } catch {
    return { status: "UNAVAILABLE", endpoint, reason: "OpenTelemetry Collector endpoint is not reachable" };
  }
}

export async function getTelemetryStatus(scenarioId = "LIVE") {
  const [mCnt, lCnt, tCnt, collector] = await Promise.all([
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(created_at) AS latest FROM metric_series WHERE labels->>'scenario_id' = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt, MAX(logged_at) AS latest FROM log_lines WHERE scenario_id = $1`, [scenarioId]),
    sql.query(`SELECT COUNT(*)::int AS cnt FROM trace_spans WHERE scenario_id = $1`, [scenarioId]),
    checkCollectorReachability(),
  ]);

  return {
    scenario_id: scenarioId,
    collector,
    signals: {
      metrics: { count: mCnt[0].cnt, latest: mCnt[0].latest, status: mCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
      logs: { count: lCnt[0].cnt, latest: lCnt[0].latest, status: lCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
      traces: { count: tCnt[0].cnt, status: tCnt[0].cnt > 0 ? "ACTIVE" : "NO_DATA" },
    },
    diagnostics: {
      accepted: diagnostics.accepted,
      rejected: diagnostics.rejected,
      last_ingestion_at: diagnostics.last_ingestion_at,
      unknown_services: [...diagnostics.unknown_services],
    },
  };
}

export async function queryMetrics({ serviceId, scenarioId = "LIVE", limit = 50, offset = 0 }) {
  const params = [scenarioId];
  let where = `labels->>'scenario_id' = $1`;
  if (serviceId) {
    params.push(serviceId);
    where += ` AND labels->>'service_id' = $${params.length}`;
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

export async function queryLogs({ serviceId, scenarioId = "LIVE", level, limit = 50, offset = 0 }) {
  const params = [scenarioId];
  let where = `scenario_id = $1`;
  if (serviceId) {
    params.push(serviceId);
    where += ` AND service_id = $${params.length}`;
  }
  if (level) {
    params.push(level.toUpperCase());
    where += ` AND level = $${params.length}`;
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

export async function queryTraces({ serviceId, scenarioId = "LIVE", traceId, limit = 50, offset = 0 }) {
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
  params.push(limit, offset);
  return sql.query(
    `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
     FROM trace_spans
     WHERE ${where}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
}

export async function getTelemetryServicesSummary(scenarioId = "LIVE") {
  return sql.query(
    `SELECT s.id, s.service_name, s.service_type,
       (SELECT COUNT(DISTINCT labels->>'instance_id')::int FROM metric_series m WHERE m.labels->>'service_id' = s.id::text AND m.labels->>'scenario_id' = $1) AS instance_count,
       (SELECT COUNT(*)::int FROM log_lines l WHERE l.service_id = s.id AND l.scenario_id = $1) AS log_count,
       (SELECT COUNT(*)::int FROM trace_spans t WHERE t.service_id = s.id AND t.scenario_id = $1) AS span_count,
       (SELECT MAX(observed_at) FROM request_observations r WHERE r.service_id = s.id AND r.scenario_id = $1) AS last_observed_at
     FROM services s
     WHERE s.is_monitored = true
     ORDER BY s.service_name ASC`,
    [scenarioId]
  );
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
