import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { metrics, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import {
  recordChildSpanTelemetry,
  recordHttpTelemetry,
} from "../adapters/otelPersistenceAdapter.js";
import {
  getTelemetryConfig,
  listMonitoredServices,
  markServiceInstrumented,
} from "../services/sharedTelemetryService.js";
import { sql } from "./neon.js";

export { getTelemetryConfig };

let sdkInstance = null;
let instruments = null;
let lastCpuUsage = process.cpuUsage();
let lastCpuTime = process.hrtime.bigint();

const traceStore = new AsyncLocalStorage();
let serviceCache = { fetchedAt: 0, byId: new Map(), names: new Set() };
const incidentServiceCache = new Map();

const UUID_EXTRACT_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

async function ensureServiceCache() {
  const now = Date.now();
  if (now - serviceCache.fetchedAt < 30000 && serviceCache.byId.size > 0) {
    return serviceCache;
  }
  try {
    const rows = await listMonitoredServices();
    const byId = new Map();
    const names = new Set();
    for (const s of rows) {
      byId.set(s.id, s.service_name);
      names.add(s.service_name);
      markServiceInstrumented(s.service_name);
    }
    serviceCache = { fetchedAt: now, byId, names };
  } catch {
    // Non-fatal during transient DB issues or unit mocks
  }
  return serviceCache;
}

async function resolveServiceForRequest(req, cfg) {
  const explicitName =
    req.headers["x-service-name"] ||
    req.query?.serviceName ||
    req.body?.serviceName;
  if (explicitName && typeof explicitName === "string") {
    return explicitName;
  }

  const cache = await ensureServiceCache();
  const pathStr = req.originalUrl || req.url || req.path || "";

  // Check service UUID in query/body/URL
  const candidateIds = [
    req.query?.serviceId,
    req.body?.serviceId,
    req.body?.service_id,
    pathStr.includes("/slo/") || pathStr.includes("/telemetry/services/") || pathStr.includes("/telemetry/metrics/") || pathStr.includes("/telemetry/logs/")
      ? pathStr.match(UUID_EXTRACT_RE)?.[1]
      : null,
  ].filter(Boolean);

  for (const id of candidateIds) {
    if (cache.byId.has(id)) {
      return cache.byId.get(id);
    }
  }

  // Resolve incident UUID -> incident's real DB service_name when hitting /incidents/:id/*
  if (pathStr.includes("/incidents/")) {
    const incId = pathStr.match(UUID_EXTRACT_RE)?.[1];
    if (incId) {
      if (incidentServiceCache.has(incId)) {
        return incidentServiceCache.get(incId);
      }
      try {
        const rows = await sql.query(
          `SELECT s.service_name FROM incidents i JOIN services s ON s.id = i.service_id WHERE i.id = $1 LIMIT 1`,
          [incId]
        );
        if (rows[0]?.service_name) {
          incidentServiceCache.set(incId, rows[0].service_name);
          if (incidentServiceCache.size > 200) incidentServiceCache.clear();
          return rows[0].service_name;
        }
      } catch {
        // Ignore transient lookup failures
      }
    }
  }

  // Gateway routes resolve dynamically to monitored edge gateway if present in DB
  if (cache.names.has("gateway-edge")) {
    return "gateway-edge";
  }
  return cfg.serviceName;
}

function resolveScenarioForRequest(req, cfg) {
  const candidate =
    req.headers["x-scenario-id"] ||
    req.query?.scenarioId ||
    req.body?.scenarioId ||
    cfg.environment ||
    "LIVE";
  return String(candidate).slice(0, 20);
}

function initInstruments() {
  if (instruments) return instruments;
  const meter = metrics.getMeter("cha-bagan-ops-ai", "1.0.0");

  const requestCounter = meter.createCounter("http_server_requests_total", {
    description: "Total HTTP requests processed by CHA-BAGAN API",
  });
  const errorCounter = meter.createCounter("http_server_errors_total", {
    description: "Total HTTP 5xx/error responses",
  });
  const durationHistogram = meter.createHistogram("http_server_duration_ms", {
    description: "HTTP request duration in milliseconds",
    unit: "ms",
  });

  const cpuGauge = meter.createObservableGauge("process_cpu_percent", {
    description: "Node.js process CPU utilization percentage",
    unit: "%",
  });
  cpuGauge.addCallback((result) => {
    const nowTime = process.hrtime.bigint();
    const elapsedUs = Number(nowTime - lastCpuTime) / 1000;
    const diff = process.cpuUsage(lastCpuUsage);
    lastCpuUsage = process.cpuUsage();
    lastCpuTime = nowTime;
    const pct = elapsedUs > 0 ? Number((((diff.user + diff.system) / elapsedUs) * 100).toFixed(2)) : 0;
    result.observe(pct);
  });

  const memGauge = meter.createObservableGauge("process_memory_rss_mb", {
    description: "Node.js process RSS memory in megabytes",
    unit: "MB",
  });
  memGauge.addCallback((result) => {
    const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
    result.observe(rssMb);
  });

  instruments = { requestCounter, errorCounter, durationHistogram };
  return instruments;
}

export function getActiveOtelContext() {
  return traceStore.getStore() || null;
}

/**
 * Execute an internal backend service step inside a genuine parent-child OpenTelemetry span.
 */
export async function withOtelSpan(operationName, attributes = {}, fn) {
  const parentCtx = traceStore.getStore();
  const tracer = trace.getTracer("cha-bagan-ops-ai", "1.0.0");
  const startNs = process.hrtime.bigint();

  return tracer.startActiveSpan(
    operationName,
    { kind: SpanKind.INTERNAL, attributes },
    async (otelSpan) => {
      const sc = otelSpan.spanContext();
      const hasRealTrace = sc?.traceId && !/^0+$/.test(sc.traceId);
      const traceId = hasRealTrace ? sc.traceId : parentCtx?.traceId || crypto.randomBytes(16).toString("hex");
      const spanId = hasRealTrace ? sc.spanId : crypto.randomBytes(8).toString("hex");
      const parentSpanId = parentCtx?.spanId || null;
      const serviceName = attributes["service.name"] || parentCtx?.serviceName || "cha-bagan-ops-ai-backend";
      const scenarioId = attributes["deployment.environment"] || parentCtx?.scenarioId || "LIVE";

      const childCtx = {
        traceId,
        spanId,
        parentSpanId,
        serviceName,
        scenarioId,
        forceCapture: parentCtx?.forceCapture || false,
      };

      return traceStore.run(childCtx, async () => {
        try {
          const out = await fn(childCtx);
          otelSpan.setStatus({ code: SpanStatusCode.OK });
          const durMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          recordChildSpanTelemetry({
            serviceName,
            scenarioId,
            operation: operationName,
            durationMs: durMs,
            statusCode: "OK",
            traceId,
            spanId,
            parentSpanId,
            attributes,
            forceCapture: childCtx.forceCapture,
          });
          return out;
        } catch (err) {
          otelSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          otelSpan.recordException(err);
          const durMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          recordChildSpanTelemetry({
            serviceName,
            scenarioId,
            operation: operationName,
            durationMs: durMs,
            statusCode: "ERROR",
            traceId,
            spanId,
            parentSpanId,
            attributes: { ...attributes, "error.message": err.message },
            forceCapture: childCtx.forceCapture,
          });
          throw err;
        } finally {
          otelSpan.end();
        }
      });
    }
  );
}

export function createOtelMiddleware() {
  const cfg = getTelemetryConfig();
  return (req, res, next) => {
    if (process.env.OTEL_DISABLED === "true") {
      return next();
    }

    const inst = initInstruments();
    const tracer = trace.getTracer("cha-bagan-ops-ai", "1.0.0");
    const start = process.hrtime.bigint();
    const scenarioId = resolveScenarioForRequest(req, cfg);
    const forceCapture = req.headers["x-otel-capture"] === "true";

    // Avoid self-ingestion infinite loops on OTLP ingestion receivers
    const rawPath = req.path || req.originalUrl || "/";
    const isSelfIngestionEndpoint = rawPath.startsWith("/api/telemetry/v1/");

    tracer.startActiveSpan(
      `HTTP ${req.method} ${rawPath}`,
      { kind: SpanKind.SERVER },
      (otelSpan) => {
        const sc = otelSpan.spanContext();
        const hasRealTrace = sc?.traceId && !/^0+$/.test(sc.traceId);
        const traceId = req.headers["x-trace-id"] || (hasRealTrace ? sc.traceId : crypto.randomBytes(16).toString("hex"));
        const spanId = hasRealTrace ? sc.spanId : crypto.randomBytes(8).toString("hex");

        const servicePromise = resolveServiceForRequest(req, cfg).catch(() => cfg.serviceName);
        const ctxState = {
          traceId: String(traceId),
          spanId: String(spanId),
          parentSpanId: null,
          serviceName: cfg.serviceName,
          scenarioId,
          forceCapture,
        };
        req.otelContext = ctxState;
        res.setHeader("x-trace-id", ctxState.traceId);

        servicePromise.then((svcName) => {
          ctxState.serviceName = svcName;
          markServiceInstrumented(svcName);
        });

        res.on("finish", async () => {
          const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
          const svcName = await servicePromise;
          ctxState.serviceName = svcName;
          const routePath = req.baseUrl
            ? `${req.baseUrl}${req.route?.path || ""}`
            : req.route?.path || req.path || "unknown";

          const attrs = {
            "http.method": req.method,
            "http.route": routePath,
            "http.status_code": res.statusCode,
            "service.name": svcName,
            "deployment.environment": scenarioId,
          };

          otelSpan.setAttributes(attrs);
          if (res.statusCode >= 500) {
            otelSpan.setStatus({ code: SpanStatusCode.ERROR });
          } else {
            otelSpan.setStatus({ code: SpanStatusCode.OK });
          }
          otelSpan.end();

          inst.requestCounter.add(1, attrs);
          inst.durationHistogram.record(Number(durationMs.toFixed(2)), attrs);
          if (res.statusCode >= 500) {
            inst.errorCounter.add(1, attrs);
          }

          if (!isSelfIngestionEndpoint) {
            recordHttpTelemetry({
              serviceName: svcName,
              scenarioId,
              route: routePath,
              method: req.method,
              statusCode: res.statusCode,
              durationMs,
              traceId: ctxState.traceId,
              spanId: ctxState.spanId,
              timestamp: new Date(),
              forceCapture,
            });
          }
        });

        traceStore.run(ctxState, () => next());
      }
    );
  };
}

export function startTelemetrySdk() {
  initInstruments();
  if (process.env.OTEL_ENABLED !== "true" || sdkInstance) {
    return null;
  }

  const cfg = getTelemetryConfig();
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: cfg.serviceName,
    [ATTR_SERVICE_VERSION]: cfg.serviceVersion,
    "deployment.environment": cfg.environment,
    "service.instance.id": cfg.instanceId,
  });

  sdkInstance = new NodeSDK({
    resource,
    traceExporter: new OTLPTraceExporter({ url: `${cfg.endpoint}/v1/traces` }),
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${cfg.endpoint}/v1/metrics` }),
      exportIntervalMillis: Number(process.env.OTEL_METRIC_EXPORT_INTERVAL_MS || 15000),
    }),
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
      }),
    ],
  });

  sdkInstance.start();
  return sdkInstance;
}
