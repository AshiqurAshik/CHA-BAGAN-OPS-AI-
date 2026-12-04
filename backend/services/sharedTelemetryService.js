import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import {
  computeCounterDeltasWithResets,
  floorToMinuteIso,
  isErrorCounterName,
  isLatencyMetricName,
  isRequestCounterName,
  toBstIso,
} from "./r8CounterResetService.js";

const PROCESS_INSTANCE_ID = process.env.HOSTNAME || crypto.randomUUID();

export function getTelemetryConfig() {
  return {
    enabled: process.env.OTEL_ENABLED === "true",
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318",
    healthEndpoint: process.env.OTEL_COLLECTOR_HEALTH_ENDPOINT || "http://localhost:13133",
    serviceName: process.env.OTEL_SERVICE_NAME || "cha-bagan-ops-ai-backend",
    serviceVersion: "1.0.0",
    environment: process.env.DEPLOYMENT_ENVIRONMENT || "LIVE",
    instanceId: PROCESS_INSTANCE_ID,
  };
}

const runtimeInstrumentedServices = new Set();

export function markServiceInstrumented(serviceName) {
  if (serviceName && serviceName !== "unknown") {
    runtimeInstrumentedServices.add(serviceName);
  }
}

export function getInstrumentedServices() {
  return [...runtimeInstrumentedServices];
}

const RANGE_TO_MS = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "72h": 72 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  all: null,
};

export function resolveWindowBounds({ range = "all", from = null, to = null, hours = null } = {}) {
  const endIso = to ? new Date(to).toISOString() : new Date().toISOString();
  if (from) {
    return { fromIso: new Date(from).toISOString(), toIso: endIso };
  }
  if (hours && Number(hours) > 0) {
    return {
      fromIso: new Date(new Date(endIso).getTime() - Number(hours) * 3600000).toISOString(),
      toIso: endIso,
    };
  }
  const ms = RANGE_TO_MS[String(range || "all").toLowerCase()] ?? null;
  if (!ms) return { fromIso: null, toIso: to ? endIso : null };
  return {
    fromIso: new Date(Date.now() - ms).toISOString(),
    toIso: endIso,
  };
}

/**
 * Compute exact percentiles (p50, p95, p99) from numeric millisecond values.
 * Never fabricates values when no supported samples exist.
 */
export function computeLatencyPercentiles(rawValues = []) {
  const vals = rawValues
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (vals.length === 0) {
    return {
      status: "NO_DATA",
      sample_count: 0,
      p50_ms: null,
      p95_ms: null,
      p99_ms: null,
      avg_ms: null,
      min_ms: null,
      max_ms: null,
    };
  }

  const pct = (p) => {
    if (vals.length === 1) return Number(vals[0].toFixed(2));
    const idx = Math.min(vals.length - 1, Math.max(0, Math.ceil((p / 100) * vals.length) - 1));
    return Number(vals[idx].toFixed(2));
  };

  const sum = vals.reduce((s, x) => s + x, 0);

  return {
    status: "OK",
    sample_count: vals.length,
    p50_ms: pct(50),
    p95_ms: pct(95),
    p99_ms: pct(99),
    avg_ms: Number((sum / vals.length).toFixed(2)),
    min_ms: Number(vals[0].toFixed(2)),
    max_ms: Number(vals[vals.length - 1].toFixed(2)),
  };
}

/**
 * Dynamic monitored service discovery from authoritative PostgreSQL services table.
 */
export async function listMonitoredServices() {
  return sql.query(
    `SELECT id, service_name, service_type, is_monitored, created_at
     FROM services
     WHERE is_monitored = TRUE
     ORDER BY service_name ASC`
  );
}

export async function resolveServiceIdentity({ serviceId = null, serviceName = null } = {}) {
  if (serviceId) {
    const rows = await sql.query(
      `SELECT id, service_name, service_type, is_monitored FROM services WHERE id = $1 LIMIT 1`,
      [serviceId]
    );
    return rows[0] || null;
  }
  if (serviceName) {
    const rows = await sql.query(
      `SELECT id, service_name, service_type, is_monitored FROM services WHERE service_name = $1 LIMIT 1`,
      [serviceName]
    );
    return rows[0] || null;
  }
  return null;
}

/**
 * Unified telemetry & latency reader across metric_series, request_observations, and trace_spans
 * with strict scenario isolation (LIVE vs DEMO/test scenarios).
 */
export async function getSharedServiceTelemetry({
  serviceId,
  serviceName = null,
  scenarioId = "LIVE",
  range = "all",
  from = null,
  to = null,
  hours = null,
  afterTimestamp = null,
} = {}) {
  const effectiveScenario = String(scenarioId || "LIVE");
  const resolved = await resolveServiceIdentity({ serviceId, serviceName });
  const targetServiceId = resolved?.id || serviceId || null;
  const targetServiceName = resolved?.service_name || serviceName || null;

  const { fromIso, toIso } = resolveWindowBounds({ range, from, to, hours });
  const effectiveFrom =
    afterTimestamp && (!fromIso || new Date(afterTimestamp) > new Date(fromIso))
      ? new Date(afterTimestamp).toISOString()
      : fromIso;

  // Query metric_series for service (strictly within scenario)
  const metParams = [effectiveScenario];
  let metWhere = `labels->>'scenario_id' = $1`;
  if (targetServiceId && targetServiceName) {
    metParams.push(targetServiceId, targetServiceName);
    metWhere += ` AND (labels->>'service_id' = $${metParams.length - 1} OR labels->>'service_name' = $${metParams.length})`;
  } else if (targetServiceId) {
    metParams.push(targetServiceId);
    metWhere += ` AND labels->>'service_id' = $${metParams.length}`;
  } else if (targetServiceName) {
    metParams.push(targetServiceName);
    metWhere += ` AND labels->>'service_name' = $${metParams.length}`;
  }
  if (effectiveFrom) {
    metParams.push(effectiveFrom);
    metWhere += ` AND window_end >= $${metParams.length}`;
  }
  if (toIso) {
    metParams.push(toIso);
    metWhere += ` AND window_end <= $${metParams.length}`;
  }

  // Query request_observations (strictly within scenario)
  const obsParams = [effectiveScenario];
  let obsWhere = `scenario_id = $1`;
  if (targetServiceId) {
    obsParams.push(targetServiceId);
    obsWhere += ` AND service_id = $${obsParams.length}`;
  }
  if (effectiveFrom) {
    obsParams.push(effectiveFrom);
    obsWhere += ` AND observed_at >= $${obsParams.length}`;
  }
  if (toIso) {
    obsParams.push(toIso);
    obsWhere += ` AND observed_at <= $${obsParams.length}`;
  }

  // Query trace_spans (strictly within scenario)
  const trParams = [effectiveScenario];
  let trWhere = `scenario_id = $1`;
  if (targetServiceId) {
    trParams.push(targetServiceId);
    trWhere += ` AND service_id = $${trParams.length}`;
  } else if (targetServiceName) {
    trParams.push(targetServiceName);
    trWhere += ` AND service_name = $${trParams.length}`;
  }

  const [metricRows, obsRows, traceRows] = await Promise.all([
    sql.query(
      `SELECT id, metric_name, value, labels, window_start, window_end, created_at
       FROM metric_series
       WHERE ${metWhere}
       ORDER BY window_end ASC`,
      metParams
    ),
    targetServiceId
      ? sql.query(
          `SELECT id, request_id, service_id, route, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
           FROM request_observations
           WHERE ${obsWhere}
           ORDER BY observed_at ASC`,
          obsParams
        )
      : Promise.resolve([]),
    sql.query(
      `SELECT id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
       FROM trace_spans
       WHERE ${trWhere}
       ORDER BY id DESC
       LIMIT 500`,
      trParams
    ),
  ]);

  // 1. Aggregate cumulative or non-cumulative counter metrics (service-level aggregate rows without merchant_id/route sub-slices)
  const aggCounterRows = metricRows.filter(
    (m) =>
      !m.labels?.merchant_id &&
      !m.labels?.route &&
      (isRequestCounterName(m.metric_name) || isErrorCounterName(m.metric_name))
  );
  const counterRows =
    aggCounterRows.length > 0
      ? aggCounterRows
      : metricRows.filter(
          (m) =>
            !m.labels?.merchant_id &&
            (isRequestCounterName(m.metric_name) || isErrorCounterName(m.metric_name))
        );
  const counterCalc = computeCounterDeltasWithResets(counterRows);
  let metReqs = 0;
  let metErrs = 0;
  for (const d of counterCalc.deltas) {
    if (isRequestCounterName(d.metric_name)) metReqs += d.delta;
    else if (isErrorCounterName(d.metric_name)) metErrs += d.delta;
  }

  // 2. Fallback direct observation totals
  const obsTotal = obsRows.length;
  const obsFailed = obsRows.filter(
    (r) => !["success", "ok", "200"].includes(String(r.outcome || "").toLowerCase())
  ).length;

  const totalRequests = metReqs > 0 ? metReqs : obsTotal;
  const failedRequests = metReqs > 0 ? Math.min(metErrs, totalRequests) : obsFailed;
  const successfulRequests = Math.max(0, totalRequests - failedRequests);
  const errorRate = totalRequests > 0 ? Number(((failedRequests / totalRequests) * 100).toFixed(2)) : null;
  const sliPct = totalRequests > 0 ? Number(((successfulRequests / totalRequests) * 100).toFixed(2)) : null;

  // 3. Latency distribution from real samples + supported quantile metrics (never fabricated)
  const rawLatencies = [];
  const p50Precomp = [];
  const p95Precomp = [];
  const p99Precomp = [];

  for (const o of obsRows) {
    if (o.latency_ms != null && Number.isFinite(Number(o.latency_ms))) {
      rawLatencies.push(Number(o.latency_ms));
    }
  }
  for (const m of metricRows) {
    const n = String(m.metric_name || "").toLowerCase();
    const val = Number(m.value);
    if (!Number.isFinite(val)) continue;
    if (n.includes("p50")) p50Precomp.push(val);
    else if (n.includes("p95")) p95Precomp.push(val);
    else if (n.includes("p99")) p99Precomp.push(val);
    else if (isLatencyMetricName(n)) rawLatencies.push(val);
  }
  for (const sp of traceRows) {
    const d = Number(sp.attributes?.duration_ms);
    if (Number.isFinite(d) && d >= 0) rawLatencies.push(d);
  }

  const dist = computeLatencyPercentiles(rawLatencies);
  const p50 =
    p50Precomp.length > 0
      ? Number((p50Precomp.reduce((s, x) => s + x, 0) / p50Precomp.length).toFixed(2))
      : dist.p50_ms;
  const p95 =
    p95Precomp.length > 0
      ? Number((p95Precomp.reduce((s, x) => s + x, 0) / p95Precomp.length).toFixed(2))
      : dist.p95_ms;
  const p99 =
    p99Precomp.length > 0
      ? Number((p99Precomp.reduce((s, x) => s + x, 0) / p99Precomp.length).toFixed(2))
      : dist.p99_ms;

  const hasLatencyData = p50 !== null || p95 !== null || p99 !== null;

  // Build minute-level timeline combining availability + latency
  const minuteMap = new Map();
  for (const d of counterCalc.deltas) {
    if (!minuteMap.has(d.minute_utc)) {
      minuteMap.set(d.minute_utc, { minute_utc: d.minute_utc, minute_bst: d.minute_bst, requests: 0, errors: 0, latencies: [] });
    }
    const b = minuteMap.get(d.minute_utc);
    if (isRequestCounterName(d.metric_name)) b.requests += d.delta;
    if (isErrorCounterName(d.metric_name)) b.errors += d.delta;
  }
  for (const o of obsRows) {
    const minIso = floorToMinuteIso(o.observed_at);
    if (!minIso) continue;
    if (!minuteMap.has(minIso)) {
      minuteMap.set(minIso, { minute_utc: minIso, minute_bst: toBstIso(minIso), requests: 0, errors: 0, latencies: [] });
    }
    const b = minuteMap.get(minIso);
    if (metReqs === 0) {
      b.requests += 1;
      if (!["success", "ok", "200"].includes(String(o.outcome || "").toLowerCase())) b.errors += 1;
    }
    if (o.latency_ms != null) b.latencies.push(Number(o.latency_ms));
  }
  for (const m of metricRows) {
    if (!isLatencyMetricName(m.metric_name)) continue;
    const minIso = floorToMinuteIso(m.window_end);
    if (!minIso) continue;
    if (!minuteMap.has(minIso)) {
      minuteMap.set(minIso, { minute_utc: minIso, minute_bst: toBstIso(minIso), requests: 0, errors: 0, latencies: [] });
    }
    minuteMap.get(minIso).latencies.push(Number(m.value));
  }

  const timeline = [...minuteMap.values()]
    .sort((a, b) => new Date(a.minute_utc).getTime() - new Date(b.minute_utc).getTime())
    .map((b) => {
      const lp = computeLatencyPercentiles(b.latencies);
      return {
        minute_utc: b.minute_utc,
        minute_bst: b.minute_bst,
        requests: b.requests,
        errors: b.errors,
        sli_percentage: b.requests > 0 ? Number((((b.requests - b.errors) / b.requests) * 100).toFixed(2)) : null,
        p50_ms: lp.p50_ms,
        p95_ms: lp.p95_ms,
        p99_ms: lp.p99_ms,
      };
    });

  return {
    service_id: targetServiceId,
    service_name: targetServiceName,
    scenario_id: effectiveScenario,
    source: metReqs > 0 ? "metric_series" : obsTotal > 0 ? "request_observations" : hasLatencyData ? "latency_only" : "NO_DATA",
    requests: {
      total: totalRequests,
      successful: successfulRequests,
      failed: failedRequests,
      error_rate_percentage: errorRate,
      sli_percentage: sliPct,
      counter_resets: counterCalc.reset_count,
    },
    latency: {
      status: hasLatencyData ? "OK" : "NO_DATA",
      sample_count: dist.sample_count || p95Precomp.length || p50Precomp.length || p99Precomp.length,
      p50_ms: p50,
      p95_ms: p95,
      p99_ms: p99,
      avg_ms: dist.avg_ms,
      min_ms: dist.min_ms,
      max_ms: dist.max_ms,
    },
    trace_count: traceRows.length,
    timeline,
  };
}

/**
 * Route-level dynamic telemetry & latency aggregation across observations, OTLP metrics, and spans.
 */
export async function getRouteTelemetry({
  serviceId = null,
  scenarioId = "LIVE",
  range = "all",
  from = null,
  to = null,
} = {}) {
  const effectiveScenario = String(scenarioId || "LIVE");
  const { fromIso, toIso } = resolveWindowBounds({ range, from, to });

  const obsParams = [effectiveScenario];
  let obsWhere = `r.scenario_id = $1`;
  if (serviceId) {
    obsParams.push(serviceId);
    obsWhere += ` AND r.service_id = $${obsParams.length}`;
  }
  if (fromIso) {
    obsParams.push(fromIso);
    obsWhere += ` AND r.observed_at >= $${obsParams.length}`;
  }
  if (toIso) {
    obsParams.push(toIso);
    obsWhere += ` AND r.observed_at <= $${obsParams.length}`;
  }

  const metParams = [effectiveScenario];
  let metWhere = `labels->>'scenario_id' = $1 AND labels->>'route' IS NOT NULL`;
  if (serviceId) {
    metParams.push(serviceId);
    metWhere += ` AND labels->>'service_id' = $${metParams.length}`;
  }
  if (fromIso) {
    metParams.push(fromIso);
    metWhere += ` AND window_end >= $${metParams.length}`;
  }
  if (toIso) {
    metParams.push(toIso);
    metWhere += ` AND window_end <= $${metParams.length}`;
  }

  const [obsRows, metRows] = await Promise.all([
    sql.query(
      `SELECT r.service_id, s.service_name, r.route, r.outcome, r.latency_ms, r.observed_at
       FROM request_observations r
       LEFT JOIN services s ON s.id = r.service_id
       WHERE ${obsWhere}
       ORDER BY r.observed_at DESC
       LIMIT 5000`,
      obsParams
    ),
    sql.query(
      `SELECT metric_name, value, labels, window_end
       FROM metric_series
       WHERE ${metWhere}
       ORDER BY window_end ASC`,
      metParams
    ),
  ]);

  const routeMap = new Map();
  const getEntry = (svcId, svcName, route, method = "ALL") => {
    const key = `${svcId || svcName}::${method}::${route}`;
    if (!routeMap.has(key)) {
      routeMap.set(key, {
        service_id: svcId,
        service_name: svcName || "unknown",
        route,
        http_method: method,
        total_requests: 0,
        failed_requests: 0,
        latencies: [],
        metric_counters: [],
        last_observed_at: null,
      });
    }
    return routeMap.get(key);
  };

  for (const r of obsRows) {
    const entry = getEntry(r.service_id, r.service_name, r.route || "/unknown", "ALL");
    entry.total_requests += 1;
    if (!["success", "ok", "200"].includes(String(r.outcome || "").toLowerCase())) {
      entry.failed_requests += 1;
    }
    if (r.latency_ms != null && Number.isFinite(Number(r.latency_ms))) {
      entry.latencies.push(Number(r.latency_ms));
    }
    if (!entry.last_observed_at || new Date(r.observed_at) > new Date(entry.last_observed_at)) {
      entry.last_observed_at = r.observed_at;
    }
  }

  for (const m of metRows) {
    const route = m.labels?.route || "/unknown";
    const method = m.labels?.http_method || "ALL";
    const entry = getEntry(m.labels?.service_id || null, m.labels?.service_name || "unknown", route, method);
    if (isLatencyMetricName(m.metric_name)) {
      entry.latencies.push(Number(m.value));
    } else if (isRequestCounterName(m.metric_name) || isErrorCounterName(m.metric_name)) {
      entry.metric_counters.push(m);
    }
    if (!entry.last_observed_at || new Date(m.window_end) > new Date(entry.last_observed_at)) {
      entry.last_observed_at = m.window_end;
    }
  }

  const routes = [];
  for (const entry of routeMap.values()) {
    let total = entry.total_requests;
    let failed = entry.failed_requests;
    if (total === 0 && entry.metric_counters.length > 0) {
      const calc = computeCounterDeltasWithResets(entry.metric_counters);
      for (const d of calc.deltas) {
        if (isRequestCounterName(d.metric_name)) total += d.delta;
        if (isErrorCounterName(d.metric_name)) failed += d.delta;
      }
    }
    const lat = computeLatencyPercentiles(entry.latencies);
    routes.push({
      service_id: entry.service_id,
      service_name: entry.service_name,
      route: entry.route,
      http_method: entry.http_method,
      total_requests: total,
      failed_requests: failed,
      error_rate_percentage: total > 0 ? Number(((failed / total) * 100).toFixed(2)) : null,
      latency_p50_ms: lat.p50_ms,
      latency_p95_ms: lat.p95_ms,
      latency_p99_ms: lat.p99_ms,
      latency_sample_count: lat.sample_count,
      last_observed_at: entry.last_observed_at,
    });
  }

  return routes.sort((a, b) => (b.failed_requests - a.failed_requests) || (b.total_requests - a.total_requests));
}

/**
 * Analyze baseline vs incident-window latency progression to pinpoint degradation onset for R2.
 */
export async function analyzeLatencyOnset({ serviceId, scenarioId = "LIVE", detectedAt = null } = {}) {
  const telemetry = await getSharedServiceTelemetry({ serviceId, scenarioId, range: "all" });
  const tl = telemetry.timeline.filter((b) => b.p95_ms !== null);
  if (tl.length === 0) {
    return {
      status: "NO_DATA",
      baseline_p95_ms: null,
      peak_p95_ms: null,
      latest_p95_ms: null,
      p50_ms: telemetry.latency.p50_ms,
      p95_ms: telemetry.latency.p95_ms,
      p99_ms: telemetry.latency.p99_ms,
      latency_spike_detected: false,
      degradation_started_at: null,
      reason: "No latency time-series points available to determine onset.",
    };
  }

  const splitIdx = Math.max(1, Math.floor(tl.length / 2));
  const baselineSlice = tl.slice(0, splitIdx);
  const recentSlice = tl.slice(splitIdx);

  const baselineVals = baselineSlice.map((b) => b.p95_ms);
  const baselineP95 = Number((baselineVals.reduce((s, x) => s + x, 0) / baselineVals.length).toFixed(2));
  const recentVals = recentSlice.map((b) => b.p95_ms);
  const peakP95 = Number(Math.max(...tl.map((b) => b.p95_ms)).toFixed(2));
  const latestP95 = tl[tl.length - 1].p95_ms;

  const thresholdMs = Math.max(200, baselineP95 * 1.5);
  const onsetBucket =
    tl.find((b) => b.p95_ms > thresholdMs) ||
    (detectedAt ? tl.find((b) => new Date(b.minute_utc).getTime() >= new Date(detectedAt).getTime() - 5 * 60000) : null);

  const spikeDetected = Boolean(
    peakP95 > thresholdMs || (recentVals.length > 0 && Math.max(...recentVals) > baselineP95 * 1.5 && Math.max(...recentVals) > 150)
  );

  return {
    status: "OK",
    baseline_p95_ms: baselineP95,
    peak_p95_ms: peakP95,
    latest_p95_ms: latestP95,
    p50_ms: telemetry.latency.p50_ms,
    p95_ms: telemetry.latency.p95_ms,
    p99_ms: telemetry.latency.p99_ms,
    latency_spike_detected: spikeDetected,
    degradation_started_at: onsetBucket?.minute_utc || null,
    degradation_started_bst: onsetBucket?.minute_bst || null,
    reason: spikeDetected
      ? `Latency jumped from baseline ${baselineP95}ms to peak ${peakP95}ms (first exceeding ${thresholdMs.toFixed(0)}ms at ${onsetBucket?.minute_utc || "recent interval"}).`
      : `Latency stayed near baseline (${baselineP95}ms -> latest ${latestP95}ms).`,
  };
}

/**
 * Capture a structured pre/post telemetry & latency snapshot for R4 planning & R5 execution evidence.
 */
export async function captureTelemetrySnapshot({ serviceId, serviceName = null, scenarioId = "LIVE" } = {}) {
  const t = await getSharedServiceTelemetry({
    serviceId,
    serviceName,
    scenarioId,
    range: "1h",
  });
  // Fallback to all-time scenario snapshot if recent 1h window has no demo rows yet
  const effective = t.source === "NO_DATA"
    ? await getSharedServiceTelemetry({ serviceId, serviceName, scenarioId, range: "all" })
    : t;

  return {
    captured_at: new Date().toISOString(),
    captured_at_bst: toBstIso(new Date()),
    service_id: effective.service_id,
    service_name: effective.service_name,
    scenario_id: effective.scenario_id,
    source: effective.source,
    total_requests: effective.requests.total,
    failed_requests: effective.requests.failed,
    sli_percentage: effective.requests.sli_percentage,
    error_rate_percentage: effective.requests.error_rate_percentage,
    latency_p50_ms: effective.latency.p50_ms,
    latency_p95_ms: effective.latency.p95_ms,
    latency_p99_ms: effective.latency.p99_ms,
    latency_status: effective.latency.status,
  };
}
