import { computeLatencyPercentiles } from "../services/sharedTelemetryService.js";
import { floorToMinuteIso } from "../services/r8CounterResetService.js";
import {
  checkCollectorReachability,
  ingestLogs,
  ingestMetrics,
  ingestTraces,
  recordExporterFailure,
} from "../services/telemetryService.js";

const isTestEnv = () =>
  process.env.NODE_ENV === "test" ||
  process.execArgv.some((a) => a.includes("--test")) ||
  Boolean(process.env.NODE_TEST_CONTEXT);

// Running per-service cumulative totals inside current process lifetime (reset-safe with R8)
const cumulativeCounters = new Map();
const minuteServiceBuckets = new Map();
const minuteRouteBuckets = new Map();
const pendingLogs = [];
const pendingSpans = [];
const instrumentedServices = new Set();

let flushTimer = null;
let flushing = false;
let lastFlushAt = null;
let lastPipelineMode = "INITIALIZING";
let lastCollectorCheck = { checkedAt: 0, status: "UNAVAILABLE" };

async function getCachedCollectorStatus() {
  const now = Date.now();
  if (now - lastCollectorCheck.checkedAt < 15000) {
    return lastCollectorCheck.status;
  }
  const probe = await checkCollectorReachability().catch(() => ({ status: "UNAVAILABLE" }));
  lastCollectorCheck = { checkedAt: now, status: probe.status || "UNAVAILABLE" };
  return lastCollectorCheck.status;
}

export function getRuntimeInstrumentationState() {
  return {
    instrumented_services: [...instrumentedServices],
    buffered_service_buckets: minuteServiceBuckets.size,
    buffered_route_buckets: minuteRouteBuckets.size,
    buffered_logs: pendingLogs.length,
    buffered_spans: pendingSpans.length,
    last_flush_at: lastFlushAt,
    pipeline_mode: lastPipelineMode,
    collector_cached_status: lastCollectorCheck.status,
  };
}

export function recordHttpTelemetry({
  serviceName,
  scenarioId = "LIVE",
  route = "/",
  method = "GET",
  statusCode = 200,
  durationMs = 0,
  traceId = null,
  spanId = null,
  parentSpanId = null,
  timestamp = new Date(),
  forceCapture = false,
} = {}) {
  if (!serviceName) return;
  if (isTestEnv() && !forceCapture && process.env.OTEL_CAPTURE_IN_TESTS !== "true") {
    return;
  }

  const normalizedScenario = String(scenarioId || "LIVE").slice(0, 20);
  const minuteIso = floorToMinuteIso(timestamp) || floorToMinuteIso(new Date());
  const dur = Number.isFinite(Number(durationMs)) ? Number(Number(durationMs).toFixed(2)) : 0;
  const isError = Number(statusCode) >= 500;

  instrumentedServices.add(serviceName);

  // 1. Update cumulative service counters (consistent with R8 cumulative reset model)
  const cumKey = `${normalizedScenario}::${serviceName}`;
  const cum = cumulativeCounters.get(cumKey) || { requests: 0, errors: 0 };
  cum.requests += 1;
  if (isError) cum.errors += 1;
  cumulativeCounters.set(cumKey, cum);

  // 2. Service-level 1-minute bucket
  const svcBucketKey = `${normalizedScenario}::${serviceName}::${minuteIso}`;
  const svcBucket = minuteServiceBuckets.get(svcBucketKey) || {
    scenario_id: normalizedScenario,
    service_name: serviceName,
    minute_utc: minuteIso,
    cum_requests: cum.requests,
    cum_errors: cum.errors,
    durations: [],
  };
  svcBucket.cum_requests = cum.requests;
  svcBucket.cum_errors = cum.errors;
  svcBucket.durations.push(dur);
  minuteServiceBuckets.set(svcBucketKey, svcBucket);

  // 3. Route-level 1-minute bucket (cumulative per route+method)
  const rCumKey = `${normalizedScenario}::${serviceName}::${method}::${route}`;
  const rCum = cumulativeCounters.get(rCumKey) || { requests: 0, errors: 0 };
  rCum.requests += 1;
  if (isError) rCum.errors += 1;
  cumulativeCounters.set(rCumKey, rCum);

  const rBucketKey = `${rCumKey}::${minuteIso}`;
  const rBucket = minuteRouteBuckets.get(rBucketKey) || {
    scenario_id: normalizedScenario,
    service_name: serviceName,
    route,
    http_method: method,
    minute_utc: minuteIso,
    cum_requests: rCum.requests,
    cum_errors: rCum.errors,
    durations: [],
  };
  rBucket.cum_requests = rCum.requests;
  rBucket.cum_errors = rCum.errors;
  rBucket.durations.push(dur);
  minuteRouteBuckets.set(rBucketKey, rBucket);

  // 4. Structured HTTP log line (capture all >=400, slow >250ms, or forced captures)
  if (isError || Number(statusCode) >= 400 || dur >= 250 || forceCapture) {
    if (pendingLogs.length < 250) {
      pendingLogs.push({
        service_name: serviceName,
        scenario_id: normalizedScenario,
        logged_at: new Date(timestamp).toISOString(),
        level: isError ? "ERROR" : Number(statusCode) >= 400 || dur >= 250 ? "WARN" : "INFO",
        message: `${method} ${route} -> HTTP ${statusCode} in ${dur}ms (service=${serviceName})`,
        trace_id: traceId || null,
      });
    }
  }

  // 5. Parent HTTP SERVER span
  if (traceId && spanId && pendingSpans.length < 250) {
    pendingSpans.push({
      service_name: serviceName,
      scenario_id: normalizedScenario,
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: parentSpanId || null,
      span_kind: "SERVER",
      status_code: isError ? "ERROR" : "OK",
      attributes: {
        "http.method": method,
        "http.route": route,
        "http.status_code": Number(statusCode),
        duration_ms: dur,
        operation: `${method} ${route}`,
      },
    });
  }

  ensureFlushTimer();
}

export function recordChildSpanTelemetry({
  serviceName,
  scenarioId = "LIVE",
  operation,
  durationMs = 0,
  statusCode = "OK",
  traceId,
  spanId,
  parentSpanId = null,
  attributes = {},
  forceCapture = false,
} = {}) {
  if (!serviceName || !traceId || !spanId) return;
  if (isTestEnv() && !forceCapture && process.env.OTEL_CAPTURE_IN_TESTS !== "true") {
    return;
  }
  instrumentedServices.add(serviceName);
  if (pendingSpans.length < 250) {
    pendingSpans.push({
      service_name: serviceName,
      scenario_id: String(scenarioId || "LIVE").slice(0, 20),
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: parentSpanId || null,
      span_kind: "INTERNAL",
      status_code: statusCode,
      attributes: {
        operation,
        duration_ms: Number(Number(durationMs).toFixed(2)),
        ...attributes,
      },
    });
  }
  ensureFlushTimer();
}

function ensureFlushTimer() {
  if (flushTimer || isTestEnv()) return;
  flushTimer = setInterval(() => {
    flushTelemetryBuffer().catch(() => {});
  }, 4000);
  if (typeof flushTimer.unref === "function") flushTimer.unref();
}

/**
 * Flush buffered OpenTelemetry measurements into PostgreSQL via R7's authoritative ingestion adapters.
 */
export async function flushTelemetryBuffer({ bypassModeCheck = false } = {}) {
  if (flushing) return { skipped: true };
  if (
    minuteServiceBuckets.size === 0 &&
    minuteRouteBuckets.size === 0 &&
    pendingLogs.length === 0 &&
    pendingSpans.length === 0
  ) {
    return { flushed: 0 };
  }

  flushing = true;
  try {
    const collectorStatus = await getCachedCollectorStatus();
    const otelSdkExportsToCollector =
      process.env.OTEL_ENABLED === "true" && collectorStatus === "CONNECTED";
    lastPipelineMode = otelSdkExportsToCollector
      ? "OTLP_COLLECTOR"
      : "DEGRADED_DIRECT_INGEST";

    // Drain buffers atomically before async DB writes
    const svcEntries = [...minuteServiceBuckets.values()];
    const routeEntries = [...minuteRouteBuckets.values()];
    const logsToWrite = pendingLogs.splice(0, pendingLogs.length);
    const spansToWrite = pendingSpans.splice(0, pendingSpans.length);
    minuteServiceBuckets.clear();
    minuteRouteBuckets.clear();

    const metricPayload = [];
    const instanceId = process.env.HOSTNAME || "backend-api-1";

    for (const b of svcEntries) {
      const lp = computeLatencyPercentiles(b.durations);
      const base = {
        service_name: b.service_name,
        scenario_id: b.scenario_id,
        instance_id: instanceId,
        window_start: b.minute_utc,
        window_end: b.minute_utc,
        exporter_mode: lastPipelineMode,
      };
      metricPayload.push(
        { ...base, metric_name: "http_server_requests_total", value: b.cum_requests },
        { ...base, metric_name: "http_server_errors_total", value: b.cum_errors }
      );
      if (lp.status === "OK") {
        metricPayload.push(
          { ...base, metric_name: "http_server_duration_ms", value: lp.avg_ms, unit: "ms" },
          { ...base, metric_name: "http_server_duration_p50", value: lp.p50_ms, unit: "ms" },
          { ...base, metric_name: "http_server_duration_p95", value: lp.p95_ms, unit: "ms" },
          { ...base, metric_name: "http_server_duration_p99", value: lp.p99_ms, unit: "ms" }
        );
      }
    }

    for (const rb of routeEntries) {
      const lp = computeLatencyPercentiles(rb.durations);
      const base = {
        service_name: rb.service_name,
        scenario_id: rb.scenario_id,
        instance_id: instanceId,
        route: rb.route,
        http_method: rb.http_method,
        window_start: rb.minute_utc,
        window_end: rb.minute_utc,
        exporter_mode: lastPipelineMode,
      };
      metricPayload.push(
        { ...base, metric_name: "http_server_requests_total", value: rb.cum_requests },
        { ...base, metric_name: "http_server_errors_total", value: rb.cum_errors }
      );
      if (lp.status === "OK") {
        metricPayload.push({
          ...base,
          metric_name: "http_server_duration_ms",
          value: lp.p95_ms ?? lp.avg_ms,
          unit: "ms",
        });
      }
    }

    const results = { metrics: null, logs: null, traces: null, pipeline_mode: lastPipelineMode };
    if (metricPayload.length > 0 && (!otelSdkExportsToCollector || bypassModeCheck)) {
      results.metrics = await ingestMetrics({ metrics: metricPayload });
      if (results.metrics?.error) recordExporterFailure("otel_direct_metrics", results.metrics.error);
    }
    if (logsToWrite.length > 0) {
      results.logs = await ingestLogs({ logs: logsToWrite });
      if (results.logs?.error) recordExporterFailure("otel_direct_logs", results.logs.error);
    }
    if (spansToWrite.length > 0 && (!otelSdkExportsToCollector || bypassModeCheck)) {
      results.traces = await ingestTraces({ spans: spansToWrite });
      if (results.traces?.error) recordExporterFailure("otel_direct_traces", results.traces.error);
    }

    lastFlushAt = new Date().toISOString();
    return results;
  } catch (err) {
    recordExporterFailure("otel_persistence_adapter", err.message);
    return { error: err.message };
  } finally {
    flushing = false;
  }
}
