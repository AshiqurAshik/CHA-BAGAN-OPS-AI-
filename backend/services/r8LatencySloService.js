import { floorToMinuteIso, toBstIso } from "./r8CounterResetService.js";

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return Number(Number(sortedAsc[idx]).toFixed(2));
}

/**
 * Evaluate independent Latency SLI (p50, p95, p99) and detect queueing before 503 errors.
 * Never fabricates unavailable percentiles.
 */
export function evaluateLatencySlo({
  metricSeries = [],
  requestObservations = [],
  latencyObjectiveMs = 250,
  p99ObjectiveMs = 500,
  availabilityErrorRate = 0,
}) {
  const p50Samples = [];
  const p95Samples = [];
  const p99Samples = [];
  const minuteLatencyMap = new Map();

  for (const m of metricSeries) {
    const name = String(m.metric_name || "").toLowerCase();
    const val = Number(m.value);
    if (Number.isNaN(val)) continue;
    const minIso = floorToMinuteIso(m.window_end);

    if (name.includes("p50") || name.endsWith("_p50")) {
      p50Samples.push({ ts: minIso, value: val });
    } else if (name.includes("p95") || name.endsWith("_p95") || name === "http_server_duration_ms" || name === "latency_ms") {
      p95Samples.push({ ts: minIso, value: val });
      if (minIso) {
        if (!minuteLatencyMap.has(minIso)) minuteLatencyMap.set(minIso, []);
        minuteLatencyMap.get(minIso).push(val);
      }
    } else if (name.includes("p99") || name.endsWith("_p99")) {
      p99Samples.push({ ts: minIso, value: val });
    }
  }

  // Fallback to raw request_observations.latency_ms only for percentiles not already in metric_series
  const obsLatencies = requestObservations
    .map((o) => ({ ts: floorToMinuteIso(o.observed_at), val: o.latency_ms != null ? Number(o.latency_ms) : null }))
    .filter((x) => x.val !== null && !Number.isNaN(x.val));

  let p50 = null;
  let p95 = null;
  let p99 = null;

  if (p50Samples.length > 0) {
    p50 = Number((p50Samples.reduce((s, x) => s + x.value, 0) / p50Samples.length).toFixed(2));
  } else if (obsLatencies.length > 0) {
    const sorted = obsLatencies.map((x) => x.val).sort((a, b) => a - b);
    p50 = percentile(sorted, 50);
  }

  if (p95Samples.length > 0) {
    p95 = Number((p95Samples.reduce((s, x) => s + x.value, 0) / p95Samples.length).toFixed(2));
  } else if (obsLatencies.length > 0) {
    const sorted = obsLatencies.map((x) => x.val).sort((a, b) => a - b);
    p95 = percentile(sorted, 95);
    for (const item of obsLatencies) {
      if (!item.ts) continue;
      if (!minuteLatencyMap.has(item.ts)) minuteLatencyMap.set(item.ts, []);
      minuteLatencyMap.get(item.ts).push(item.val);
    }
  }

  if (p99Samples.length > 0) {
    p99 = Number((p99Samples.reduce((s, x) => s + x.value, 0) / p99Samples.length).toFixed(2));
  } else if (obsLatencies.length > 0) {
    const sorted = obsLatencies.map((x) => x.val).sort((a, b) => a - b);
    p99 = percentile(sorted, 99);
  }

  const timeSeries = [...minuteLatencyMap.entries()]
    .sort((a, b) => new Date(a[0]).getTime() - new Date(b[0]).getTime())
    .map(([minuteUtc, vals]) => {
      const sorted = [...vals].sort((a, b) => a - b);
      const bucketVal = p95Samples.length > 0
        ? Number((vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(2))
        : percentile(sorted, 95);
      return {
        minute_utc: minuteUtc,
        minute_bst: toBstIso(minuteUtc),
        p95_ms: bucketVal,
        meets_objective: bucketVal <= Number(latencyObjectiveMs),
      };
    });

  if (p50 === null && p95 === null && p99 === null) {
    return {
      status: "NO_DATA",
      objective_ms: Number(latencyObjectiveMs),
      p99_objective_ms: Number(p99ObjectiveMs),
      p50_ms: null,
      p95_ms: null,
      p99_ms: null,
      latency_sli_percentage: null,
      meets_slo: null,
      queueing_detected: false,
      reason: "No latency percentile or request duration samples available.",
      time_series: [],
    };
  }

  const goodSlices = timeSeries.filter((t) => t.meets_objective).length;
  const latencySliPct =
    timeSeries.length > 0
      ? Number(((goodSlices / timeSeries.length) * 100).toFixed(2))
      : p95 !== null
      ? p95 <= Number(latencyObjectiveMs) ? 100 : 0
      : null;

  const latestBucket = timeSeries.length > 0 ? timeSeries[timeSeries.length - 1] : null;
  const recentTail = timeSeries.slice(-2);
  const recentTailBreached =
    recentTail.length >= 2 && recentTail.every((t) => !t.meets_objective);

  const p95Breached = p95 !== null && p95 > Number(latencyObjectiveMs);
  const p99Breached = p99 !== null && p99 > Number(p99ObjectiveMs);
  const breached = p95Breached || p99Breached || recentTailBreached;
  const queueingDetected = breached && Number(availabilityErrorRate || 0) === 0;
  const observedPeakOrLatest = latestBucket ? latestBucket.p95_ms : p95;

  return {
    status: breached ? "BREACHING" : "HEALTHY",
    objective_ms: Number(latencyObjectiveMs),
    p99_objective_ms: Number(p99ObjectiveMs),
    p50_ms: p50,
    p95_ms: p95,
    p99_ms: p99,
    latest_p95_ms: latestBucket ? latestBucket.p95_ms : p95,
    recent_tail_breached: recentTailBreached,
    latency_sli_percentage: latencySliPct,
    meets_slo: !breached,
    queueing_detected: queueingDetected,
    reason: queueingDetected
      ? `Queueing / latency degradation detected (latest p95=${observedPeakOrLatest}ms, window p95=${p95}ms > ${latencyObjectiveMs}ms objective) before HTTP 503 errors appeared.`
      : breached
      ? `Latency SLI breached objective (latest p95=${observedPeakOrLatest}ms, window p95=${p95}ms vs ${latencyObjectiveMs}ms target).`
      : `Latency SLI within objective (p95=${p95 ?? "N/A"}ms <= ${latencyObjectiveMs}ms).`,
    time_series: timeSeries,
  };
}
