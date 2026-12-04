import { sql } from "../config/neon.js";
import { calculateSliAndBudget, classifyObservations, getActiveSloConfig } from "./sloService.js";
import {
  computeCounterDeltasWithResets,
  floorToMinuteIso,
  isErrorCounterName,
  isRequestCounterName,
  toBstIso,
  toBstLabel,
} from "./r8CounterResetService.js";
import { detectScrapeGaps } from "./r8ScrapeGapService.js";
import { evaluateLatencySlo } from "./r8LatencySloService.js";
import { evaluateMerchantSlos } from "./r8MerchantSloService.js";
import { evaluateLowTrafficGuard } from "./r8LowTrafficGuard.js";
import { evaluateFourTierAlerts } from "./r8AlertEvaluationService.js";

/**
 * R8 Authoritative 72-Hour, One-Minute Multi-Dimensional SLO Evaluation
 * Reuses R1's slo_configs & calculateSliAndBudget/classifyObservations and integrates R7 telemetry.
 */
export async function evaluateAdvancedSlo({
  serviceId,
  scenarioId = "LIVE",
  hours = 72,
  from = null,
  to = null,
  merchantId = null,
  sloType = "all",
  latencyObjectiveMs = 250,
  p99ObjectiveMs = 500,
  minTrafficRequests = 100,
  persist = false,
}) {
  const svcRows = await sql.query(`SELECT id, service_name, service_type FROM services WHERE id = $1 LIMIT 1`, [serviceId]);
  if (svcRows.length === 0) return null;
  const service = svcRows[0];

  const config = await getActiveSloConfig(serviceId);
  if (!config) {
    return {
      error: `Active SLO configuration not found for '${service.service_name}'.`,
      code: "SLO_CONFIG_NOT_FOUND",
      status: 404,
    };
  }

  const normalizedScenario = scenarioId || "LIVE";
  const evalHours = Math.min(72, Math.max(1, Number(hours) || 72));
  const totalMinutes = evalHours * 60;

  // Determine window anchor strictly from latest sample when evaluating historical scenarios
  const [metricRows, obsRows, traceRows] = await Promise.all([
    sql.query(
      `SELECT id, metric_name, value, labels, window_start, window_end, created_at
       FROM metric_series
       WHERE labels->>'scenario_id' = $1
         AND (labels->>'service_id' = $2 OR labels->>'service_name' = $3)
       ORDER BY window_end ASC`,
      [normalizedScenario, serviceId, service.service_name]
    ),
    sql.query(
      `SELECT id, scenario_id, request_id, service_id, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
       FROM request_observations
       WHERE service_id = $1 AND scenario_id = $2
       ORDER BY observed_at ASC`,
      [serviceId, normalizedScenario]
    ),
    sql.query(
      `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
       FROM trace_spans
       WHERE scenario_id = $1
         AND (service_id = $2 OR service_name = $3)`,
      [normalizedScenario, serviceId, service.service_name]
    ),
  ]);

  const toDate = to ? new Date(to) : null;
  let refMs;
  if (toDate && !Number.isNaN(toDate.getTime())) {
    refMs = toDate.getTime();
  } else {
    const latestMetricMs = metricRows.length > 0 ? new Date(metricRows[metricRows.length - 1].window_end).getTime() : 0;
    const latestObsMs = obsRows.length > 0 ? new Date(obsRows[obsRows.length - 1].observed_at).getTime() : 0;
    const latestDataMs = Math.max(latestMetricMs, latestObsMs);
    refMs = latestDataMs > 0 ? latestDataMs : Date.now();
  }

  const fromDate = from ? new Date(from) : null;
  const startMs =
    fromDate && !Number.isNaN(fromDate.getTime())
      ? fromDate.getTime()
      : refMs - (totalMinutes - 1) * 60000;

  const filteredMetrics = metricRows.filter((m) => {
    const t = new Date(m.window_end).getTime();
    return t >= startMs && t <= refMs;
  });
  const filteredObs = obsRows.filter((o) => {
    const t = new Date(o.observed_at).getTime();
    return t >= startMs && t <= refMs;
  });

  // Aggregate service-level 1-minute counters (excluding per-merchant & per-route sub-slices unless no aggregate stream exists)
  const aggCounterMetrics = filteredMetrics.filter(
    (m) =>
      (isRequestCounterName(m.metric_name) || isErrorCounterName(m.metric_name)) &&
      !m.labels?.merchant_id &&
      !m.labels?.route
  );
  const counterSourceMetrics =
    aggCounterMetrics.length > 0
      ? aggCounterMetrics
      : filteredMetrics.filter((m) => isRequestCounterName(m.metric_name) || isErrorCounterName(m.metric_name));

  const counterCalc = computeCounterDeltasWithResets(counterSourceMetrics);

  const minuteMap = new Map();
  const requestMinuteSet = new Set();
  const errorMinuteSet = new Set();
  const latencyMinuteSet = new Set();
  const observedMinuteSet = new Set();

  for (const m of filteredMetrics) {
    const name = String(m.metric_name || "").toLowerCase();
    const minIso = floorToMinuteIso(m.window_end);
    if (!minIso) continue;
    if (name.includes("p95") || name.includes("p50") || name.includes("p99") || name.includes("duration") || name.includes("latency")) {
      latencyMinuteSet.add(minIso);
      observedMinuteSet.add(minIso);
    }
  }

  const usingCounterMetrics = counterCalc.deltas.length > 0;
  let totalRequests = 0;
  let totalErrors = 0;

  if (usingCounterMetrics) {
    for (const d of counterCalc.deltas) {
      observedMinuteSet.add(d.minute_utc);
      if (!minuteMap.has(d.minute_utc)) {
        minuteMap.set(d.minute_utc, {
          minute_utc: d.minute_utc,
          minute_bst: d.minute_bst,
          minute_bst_label: toBstLabel(d.minute_utc),
          requests: 0,
          errors: 0,
          reset_detected: false,
        });
      }
      const bucket = minuteMap.get(d.minute_utc);
      if (isRequestCounterName(d.metric_name)) {
        bucket.requests += d.delta;
        totalRequests += d.delta;
        requestMinuteSet.add(d.minute_utc);
      } else if (isErrorCounterName(d.metric_name)) {
        bucket.errors += d.delta;
        totalErrors += d.delta;
        errorMinuteSet.add(d.minute_utc);
      }
      if (d.reset_detected) bucket.reset_detected = true;
    }
  } else if (filteredObs.length > 0) {
    const obsByMin = new Map();
    for (const obs of filteredObs) {
      const minIso = floorToMinuteIso(obs.observed_at);
      if (!minIso) continue;
      if (!obsByMin.has(minIso)) obsByMin.set(minIso, []);
      obsByMin.get(minIso).push(obs);
    }
    for (const [minIso, rows] of obsByMin.entries()) {
      const c = classifyObservations(rows, config.exclusions, normalizedScenario);
      observedMinuteSet.add(minIso);
      if (c.eligible_requests > 0) requestMinuteSet.add(minIso);
      if (c.failed_requests > 0) errorMinuteSet.add(minIso);
      if (rows.some((r) => r.latency_ms != null)) latencyMinuteSet.add(minIso);

      totalRequests += c.eligible_requests;
      totalErrors += c.failed_requests;
      minuteMap.set(minIso, {
        minute_utc: minIso,
        minute_bst: toBstIso(minIso),
        minute_bst_label: toBstLabel(minIso),
        requests: c.eligible_requests,
        errors: c.failed_requests,
        reset_detected: false,
      });
    }
  }

  const normalizedBuckets = [...minuteMap.values()]
    .map((b) => {
      const req = Math.max(0, Math.round(b.requests));
      const err = Math.min(req, Math.max(0, Math.round(b.errors)));
      const sli = req > 0 ? Number((((req - err) / req) * 100).toFixed(4)) : null;
      return {
        ...b,
        requests: req,
        errors: err,
        sli_percentage: sli,
        meets_slo: sli !== null ? sli >= Number(config.objective) : null,
      };
    })
    .sort((a, b) => new Date(a.minute_utc).getTime() - new Date(b.minute_utc).getTime());

  // Reuse R1's exact calculateSliAndBudget for aggregate counts
  const aggReq = Math.max(0, Math.round(totalRequests));
  const aggErr = Math.min(aggReq, Math.max(0, Math.round(totalErrors)));
  const aggCounts = {
    total_requests: aggReq,
    eligible_requests: aggReq,
    successful_requests: Math.max(0, aggReq - aggErr),
    failed_requests: aggErr,
    excluded_canary: 0,
    excluded_mesh_rejected: 0,
    excluded_retry: 0,
    total_excluded: 0,
  };
  const aggregateSli = calculateSliAndBudget(aggCounts, config.objective, Number(config.window_days));

  // Scrape Gaps & No-Data Alerts
  const scrapeGaps = detectScrapeGaps({
    observedMinuteSet,
    requestMinuteSet,
    errorMinuteSet,
    latencyMinuteSet,
    windowEnd: new Date(refMs),
    totalMinutes,
  });

  // Independent Latency SLI
  const latencySlo = evaluateLatencySlo({
    metricSeries: filteredMetrics,
    requestObservations: filteredObs,
    latencyObjectiveMs,
    p99ObjectiveMs,
    availabilityErrorRate: aggregateSli.error_rate_percentage || 0,
  });

  // Independent Per-Merchant SLI
  const merchantSlo = evaluateMerchantSlos({
    metricSeries: filteredMetrics,
    traceSpans: traceRows,
    objective: Number(config.objective),
    merchantFilter: merchantId || null,
  });

  // Configurable Low-Traffic Guard
  const lowTrafficGuard = evaluateLowTrafficGuard({
    actualRequests: aggReq,
    minTrafficRequests,
    breachingMerchants: merchantSlo.breaching_merchants,
  });

  // Four-Tier Burn-Rate Evaluation + Alert State Transitions
  const alerts = await evaluateFourTierAlerts({
    serviceId,
    scenarioId: normalizedScenario,
    minuteBuckets: normalizedBuckets,
    ladder: config.ladder,
    objective: Number(config.objective),
    referenceTime: new Date(refMs),
    lowTrafficGuard,
    noDataAlert: scrapeGaps.no_data_alert,
    persist,
  });

  // Occurrences vs Timeslices Comparison (filtered by sloType / merchantId)
  const selectedMerchant = merchantId
    ? merchantSlo.merchants.find((m) => m.merchant_id === merchantId) || null
    : null;

  const isLatencyScope = sloType === "latency";
  const observedAvailSlices = normalizedBuckets.filter((b) => b.requests > 0);
  const goodAvailSlices = observedAvailSlices.filter((b) => b.meets_slo === true).length;

  const occSli = selectedMerchant
    ? selectedMerchant.sli_percentage
    : isLatencyScope
    ? latencySlo.latency_sli_percentage
    : aggregateSli.sli_percentage;

  const timesliceObserved = selectedMerchant
    ? selectedMerchant.timeslices.observed_slices
    : isLatencyScope
    ? latencySlo.time_series.length
    : observedAvailSlices.length;

  const timesliceGood = selectedMerchant
    ? selectedMerchant.timeslices.good_slices
    : isLatencyScope
    ? latencySlo.time_series.filter((t) => t.meets_objective).length
    : goodAvailSlices;

  const timesliceSli =
    timesliceObserved > 0
      ? Number(((timesliceGood / timesliceObserved) * 100).toFixed(4))
      : null;

  const occurrencesVsTimeslices = {
    scope: selectedMerchant ? `merchant:${selectedMerchant.merchant_id}` : "service",
    slo_type: sloType,
    occurrences: {
      total_events: selectedMerchant ? selectedMerchant.total_requests : aggReq,
      good_events: selectedMerchant ? selectedMerchant.successful_requests : aggCounts.successful_requests,
      failed_events: selectedMerchant ? selectedMerchant.failed_requests : aggCounts.failed_requests,
      sli_percentage: occSli,
      status: occSli === null ? "NO_DATA" : occSli >= Number(config.objective) ? "HEALTHY" : "BREACHING",
    },
    timeslices: {
      interval_minutes: 1,
      total_window_slices: totalMinutes,
      observed_slices: timesliceObserved,
      good_slices: timesliceGood,
      bad_slices: Math.max(0, timesliceObserved - timesliceGood),
      missing_slices: scrapeGaps.missing_intervals,
      sli_percentage: timesliceSli,
      status: timesliceSli === null ? "NO_DATA" : timesliceSli >= Number(config.objective) ? "HEALTHY" : "BREACHING",
    },
    difference_percentage:
      occSli !== null && timesliceSli !== null ? Number((occSli - timesliceSli).toFixed(4)) : null,
  };

  // Determine canonical R8 aggregate status
  let canonicalStatus = "HEALTHY";
  if (scrapeGaps.no_data_alert.status === "FIRING" && aggReq === 0) {
    canonicalStatus = "NO_DATA";
  } else if (aggReq === 0) {
    canonicalStatus = "INSUFFICIENT_DATA";
  } else if (lowTrafficGuard.status === "INSUFFICIENT_TRAFFIC") {
    canonicalStatus = "INSUFFICIENT_TRAFFIC";
  } else if (aggregateSli.meets_slo === false || alerts.overall_status === "BREACHING") {
    canonicalStatus = "BREACHING";
  }

  return {
    service,
    scenario_id: normalizedScenario,
    timezone: "Asia/Dhaka (UTC+6)",
    evaluated_at_utc: new Date(refMs).toISOString(),
    evaluated_at_bst: toBstIso(refMs),
    evaluated_at_bst_label: toBstLabel(refMs),
    window: {
      hours: evalHours,
      total_one_minute_intervals: totalMinutes,
      start_utc: new Date(startMs).toISOString(),
      end_utc: new Date(refMs).toISOString(),
      start_bst: toBstIso(startMs),
      end_bst: toBstIso(refMs),
      start_bst_label: toBstLabel(startMs),
      end_bst_label: toBstLabel(refMs),
    },
    status: canonicalStatus,
    config: {
      objective: Number(config.objective),
      window_days: Number(config.window_days),
      latency_objective_ms: Number(latencyObjectiveMs),
      min_traffic_requests: Number(minTrafficRequests),
      ladder: config.ladder,
      exclusions: config.exclusions,
    },
    overview: {
      overall_sli: aggregateSli.sli_percentage,
      slo_objective: Number(config.objective),
      error_rate_percentage: aggregateSli.error_rate_percentage,
      total_requests: aggReq,
      failed_requests: aggErr,
      error_budget: aggregateSli.error_budget,
      current_burn_rate: alerts.triggered_tier?.short_burn_rate ?? alerts.tiers[0]?.short_burn_rate ?? null,
      coverage_percentage: scrapeGaps.coverage_percentage,
      source: usingCounterMetrics ? "r7_metric_series_1m" : "r1_request_observations_bucketed",
    },
    alerts,
    telemetry_integrity: {
      ...scrapeGaps,
      counter_resets: [...counterCalc.resets, ...merchantSlo.resets],
      counter_reset_count: counterCalc.reset_count + merchantSlo.resets.length,
    },
    latency_slo: latencySlo,
    merchant_slo: {
      aggregate_sli: aggregateSli.sli_percentage,
      aggregate_status: canonicalStatus,
      merchants: merchantSlo.merchants,
      breaching_merchants: merchantSlo.breaching_merchants,
      hidden_failure_detected:
        aggregateSli.meets_slo === true && merchantSlo.breaching_merchants.length > 0,
    },
    low_traffic_guard: lowTrafficGuard,
    occurrences_vs_timeslices: occurrencesVsTimeslices,
    time_series_1m: normalizedBuckets.slice(-180), // cap JSON payload to last 180 buckets for fast rendering while returning full 72h aggregates
    total_buckets_evaluated: normalizedBuckets.length,
  };
}
