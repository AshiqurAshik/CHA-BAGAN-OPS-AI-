import crypto from "node:crypto";
import { metrics } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

let sdkInstance = null;
let instruments = null;
let lastCpuUsage = process.cpuUsage();
let lastCpuTime = process.hrtime.bigint();

export function getTelemetryConfig() {
  return {
    enabled: process.env.OTEL_ENABLED === "true",
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318",
    healthEndpoint: process.env.OTEL_COLLECTOR_HEALTH_ENDPOINT || "http://localhost:13133",
    serviceName: process.env.OTEL_SERVICE_NAME || "cha-bagan-ops-ai-backend",
    serviceVersion: "1.0.0",
    environment: process.env.DEPLOYMENT_ENVIRONMENT || "LIVE",
    instanceId: process.env.HOSTNAME || crypto.randomUUID(),
  };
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

export function createOtelMiddleware() {
  return (req, res, next) => {
    if (process.env.OTEL_ENABLED !== "true") {
      return next();
    }
    const inst = initInstruments();
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const attrs = {
        "http.method": req.method,
        "http.route": req.route?.path || req.path || "unknown",
        "http.status_code": res.statusCode,
      };
      inst.requestCounter.add(1, attrs);
      inst.durationHistogram.record(Number(durationMs.toFixed(2)), attrs);
      if (res.statusCode >= 500) {
        inst.errorCounter.add(1, attrs);
      }
    });
    next();
  };
}

export function startTelemetrySdk() {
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
  initInstruments();
  return sdkInstance;
}
