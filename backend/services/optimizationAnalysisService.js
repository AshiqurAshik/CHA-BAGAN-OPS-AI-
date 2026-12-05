import { getLiveApiMetricsSnapshot, getMetricsHistory } from "./monitoringMetricsService.js";
import { ensureOptimizationSchema, queryRows } from "./optimizationSchema.js";

function computeSlope(values) {
  const n = values.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return 0;
  return Number(((n * sumXY - sumX * sumY) / denom).toFixed(3));
}

function movingAverage(values, windowSize = 5) {
  if (!values.length) return 0;
  const slice = values.slice(-Math.min(windowSize, values.length));
  return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(2));
}

export async function collectOptimizationTelemetry({ serviceName = "cha-bagan-backend", overrides = null } = {}) {
  await ensureOptimizationSchema();
  const live = await getLiveApiMetricsSnapshot();
  const history = getMetricsHistory({ limit: 30 });

  const serviceStates = await queryRows(
    `SELECT service_name, replicas, worker_concurrency, cpu_limit_millicores, memory_limit_mb, cache_enabled, db_pool_size, updated_at
     FROM optimization_runtime_state
     ORDER BY service_name ASC`
  );
  const targetState =
    serviceStates.find((s) => s.service_name === serviceName) ||
    serviceStates[0] || {
      service_name: serviceName,
      replicas: 2,
      worker_concurrency: 4,
      cpu_limit_millicores: 1000,
      memory_limit_mb: 512,
      cache_enabled: false,
      db_pool_size: 10,
    };

  const sloRows = await queryRows(
    `SELECT service_name, availability_target, latency_target_ms, latency_compliance_pct, success_rate_target
     FROM monitoring_slo_configs
     WHERE service_name = $1
     LIMIT 1`,
    [serviceName]
  );
  const sloConfig = sloRows[0] || {
    service_name: serviceName,
    availability_target: 99.9,
    latency_target_ms: 500,
    latency_compliance_pct: 95,
    success_rate_target: 99,
  };

  const baseMetrics = {
    cpu_pct: overrides?.cpu_pct ?? Math.max(live.infrastructure?.process?.cpu_usage_pct || 0, live.infrastructure?.host?.cpu_estimate_pct || 0),
    memory_used_pct: overrides?.memory_used_pct ?? (live.infrastructure?.host?.memory_used_pct || 0),
    heap_used_mb: overrides?.heap_used_mb ?? (live.infrastructure?.process?.heap_used_mb || 0),
    event_loop_pct: overrides?.event_loop_pct ?? (live.infrastructure?.process?.event_loop_utilization_pct || 0),
    avg_latency_ms: overrides?.avg_latency_ms ?? (live.avg_response_time_ms || 0),
    p95_latency_ms: overrides?.p95_latency_ms ?? (live.p95_latency_ms || 0),
    p99_latency_ms: overrides?.p99_latency_ms ?? (live.p99_latency_ms || 0),
    rps: overrides?.rps ?? (live.requests_per_second || 0),
    active_requests: overrides?.active_requests ?? (live.active_requests || 0),
    error_rate_pct: overrides?.error_rate_pct ?? (live.error_rate_pct || 0),
    db_avg_latency_ms: overrides?.db_avg_latency_ms ?? 18,
    queue_depth: overrides?.queue_depth ?? 0,
  };

  return {
    service_name: serviceName,
    metrics: baseMetrics,
    history,
    runtime_state: targetState,
    all_service_states: serviceStates,
    slo_config: sloConfig,
    collected_at: new Date().toISOString(),
  };
}

export function analyzePerformanceAndTrends(telemetry) {
  const { service_name, metrics, history, runtime_state, slo_config } = telemetry;
  const anomalies = [];

  const latencySeries = history.map((h) => Number(h.p95_latency_ms || 0));
  const cpuSeries = history.map((h) => Number(h.cpu_pct || 0));
  const errorSeries = history.map((h) => Number(h.error_rate_pct || 0));

  const latencyMa = movingAverage(latencySeries, 5);
  const latencySlope = computeSlope(latencySeries);
  const cpuMa = movingAverage(cpuSeries, 5);
  const cpuSlope = computeSlope(cpuSeries);
  const errorSlope = computeSlope(errorSeries);

  const latencyTarget = Number(slo_config?.latency_target_ms || 500);

  if (metrics.cpu_pct >= 75 || metrics.event_loop_pct >= 70) {
    anomalies.push({
      problem_type: "CPU_BOTTLENECK",
      severity: metrics.cpu_pct >= 90 ? "HIGH" : "MEDIUM",
      detected_problem: `High CPU / event-loop saturation (${metrics.cpu_pct}% CPU, ${metrics.event_loop_pct}% ELU)`,
      root_cause_hypothesis: `Compute saturation on ${service_name} exceeding safe headroom (${runtime_state.cpu_limit_millicores}m limit, ${runtime_state.replicas} replicas).`,
      metric_evidence: { cpu_pct: metrics.cpu_pct, event_loop_pct: metrics.event_loop_pct, cpu_ma: cpuMa },
    });
  }

  if (metrics.memory_used_pct >= 80 || metrics.heap_used_mb >= runtime_state.memory_limit_mb * 0.8) {
    anomalies.push({
      problem_type: "MEMORY_PRESSURE",
      severity: metrics.memory_used_pct >= 90 ? "HIGH" : "MEDIUM",
      detected_problem: `Memory pressure detected (${metrics.memory_used_pct}% host / ${metrics.heap_used_mb}MB heap vs ${runtime_state.memory_limit_mb}MB limit)`,
      root_cause_hypothesis: `Heap/memory utilization approaching container limit on ${service_name}, risking OOM or GC stalls.`,
      metric_evidence: { memory_used_pct: metrics.memory_used_pct, heap_used_mb: metrics.heap_used_mb, memory_limit_mb: runtime_state.memory_limit_mb },
    });
  }

  if (metrics.p95_latency_ms >= latencyTarget * 0.7 || (latencySlope > 5 && latencyMa > 100)) {
    anomalies.push({
      problem_type: "LATENCY_SPIKE",
      severity: metrics.p95_latency_ms >= latencyTarget ? "HIGH" : "MEDIUM",
      detected_problem: `API P95 latency elevated (${metrics.p95_latency_ms}ms vs ${latencyTarget}ms SLO target)`,
      root_cause_hypothesis: runtime_state.cache_enabled
        ? `Upstream/worker contention increasing tail latency on ${service_name}.`
        : `Uncached read path and request concurrency causing tail latency growth on ${service_name}.`,
      metric_evidence: { p95_latency_ms: metrics.p95_latency_ms, latency_ma: latencyMa, latency_slope: latencySlope },
    });
  }

  if (metrics.db_avg_latency_ms >= 80) {
    anomalies.push({
      problem_type: "DB_SLOW_QUERY",
      severity: metrics.db_avg_latency_ms >= 150 ? "HIGH" : "MEDIUM",
      detected_problem: `PostgreSQL query latency elevated (${metrics.db_avg_latency_ms}ms avg, pool size ${runtime_state.db_pool_size})`,
      root_cause_hypothesis: `Connection pool saturation or unindexed query contention on ${service_name} with db_pool_size=${runtime_state.db_pool_size}.`,
      metric_evidence: { db_avg_latency_ms: metrics.db_avg_latency_ms, db_pool_size: runtime_state.db_pool_size },
    });
  }

  if (metrics.queue_depth >= 25 || metrics.active_requests > runtime_state.worker_concurrency * 2) {
    anomalies.push({
      problem_type: "QUEUE_BUILDUP",
      severity: metrics.queue_depth >= 75 ? "HIGH" : "MEDIUM",
      detected_problem: `Queue / concurrency buildup (queue=${metrics.queue_depth}, active=${metrics.active_requests}, concurrency=${runtime_state.worker_concurrency})`,
      root_cause_hypothesis: `Worker concurrency (${runtime_state.worker_concurrency}) is insufficient for current request/job arrival rate.`,
      metric_evidence: { queue_depth: metrics.queue_depth, active_requests: metrics.active_requests, worker_concurrency: runtime_state.worker_concurrency },
    });
  }

  if (metrics.error_rate_pct >= 1.0 || errorSlope > 0.25) {
    anomalies.push({
      problem_type: "SLO_DEGRADATION",
      severity: metrics.error_rate_pct >= 2.5 ? "HIGH" : "MEDIUM",
      detected_problem: `Elevated 5xx error rate (${metrics.error_rate_pct}%) threatening SLO budget`,
      root_cause_hypothesis: `Repeated error responses on ${service_name} eroding error budget before formal incident threshold.`,
      metric_evidence: { error_rate_pct: metrics.error_rate_pct, error_slope: errorSlope },
    });
  }

  if (anomalies.length === 0 && metrics.cpu_pct < 12 && runtime_state.replicas > 2) {
    anomalies.push({
      problem_type: "RESOURCE_OVERALLOCATION",
      severity: "LOW",
      detected_problem: `Resource over-allocation (${metrics.cpu_pct}% CPU across ${runtime_state.replicas} replicas)`,
      root_cause_hypothesis: `${service_name} is provisioned with ${runtime_state.replicas} replicas while utilization remains consistently low.`,
      metric_evidence: { cpu_pct: metrics.cpu_pct, replicas: runtime_state.replicas },
    });
  }

  const predictions = [];
  if (cpuSlope > 1.5 || metrics.cpu_pct >= 65) {
    predictions.push({
      signal: "CPU Saturation",
      risk: metrics.cpu_pct >= 80 ? "HIGH" : "MEDIUM",
      trend_slope: cpuSlope,
      moving_avg: cpuMa,
      forecast: `CPU trending upward (${cpuSlope >= 0 ? "+" : ""}${cpuSlope}/interval); proactive scaling recommended before 85% threshold.`,
    });
  }
  if (latencySlope > 3 || metrics.p95_latency_ms >= latencyTarget * 0.6) {
    predictions.push({
      signal: "SLO Latency Breach",
      risk: metrics.p95_latency_ms >= latencyTarget * 0.85 ? "HIGH" : "MEDIUM",
      trend_slope: latencySlope,
      moving_avg: latencyMa,
      forecast: `P95 latency moving average ${latencyMa}ms approaching ${latencyTarget}ms SLO target.`,
    });
  }
  if (metrics.memory_used_pct >= 75) {
    predictions.push({
      signal: "Memory Exhaustion",
      risk: metrics.memory_used_pct >= 88 ? "HIGH" : "MEDIUM",
      trend_slope: 0,
      moving_avg: metrics.memory_used_pct,
      forecast: `Memory usage at ${metrics.memory_used_pct}% risks container OOM if traffic spikes.`,
    });
  }

  return {
    service_name,
    anomalies,
    predictions,
    trends: {
      latency_moving_avg_ms: latencyMa,
      latency_slope: latencySlope,
      cpu_moving_avg_pct: cpuMa,
      cpu_slope: cpuSlope,
      error_slope: errorSlope,
    },
  };
}
