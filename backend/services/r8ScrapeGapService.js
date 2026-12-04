import { toBstIso, toBstLabel } from "./r8CounterResetService.js";

/**
 * R8 Scrape-Gap & No-Data Alert Detector
 * Supports up to 4,320 one-minute intervals (72 hours).
 * Distinguishes service-wide gaps vs metric-specific gaps and generates NO_DATA alerts.
 */
export function detectScrapeGaps({
  observedMinuteSet = new Set(),
  requestMinuteSet = null,
  errorMinuteSet = null,
  latencyMinuteSet = null,
  windowEnd = new Date(),
  totalMinutes = 4320,
  minGapMinutes = 2,
}) {
  const endD = new Date(windowEnd);
  endD.setUTCSeconds(0, 0);
  const endMs = endD.getTime();
  const count = Math.min(Math.max(1, Number(totalMinutes) || 4320), 4320);
  const startMs = endMs - (count - 1) * 60000;

  if (observedMinuteSet.size === 0) {
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();
    return {
      total_intervals: count,
      observed_intervals: 0,
      missing_intervals: count,
      coverage_percentage: 0,
      gaps: [
        {
          start_utc: startIso,
          end_utc: endIso,
          start_bst: toBstIso(startIso),
          end_bst: toBstIso(endIso),
          start_bst_label: toBstLabel(startIso),
          end_bst_label: toBstLabel(endIso),
          duration_minutes: count,
          scope: "ENTIRE_SERVICE",
          missing_metrics: ["requests", "errors", "latency"],
        },
      ],
      no_data_alert: {
        status: "FIRING",
        code: "NO_DATA",
        severity: "critical",
        reason: `No one-minute telemetry intervals observed across ${count} evaluated intervals.`,
        active_gap_minutes: count,
        recovered_at_utc: null,
        recovered_at_bst: null,
      },
    };
  }

  // Only count gaps starting from first observed sample within the window (or full window if trailing gap exists)
  const sortedObserved = [...observedMinuteSet].sort();
  const firstObsMs = new Date(sortedObserved[0]).getTime();
  const effectiveStartMs = Math.max(startMs, firstObsMs);

  const gaps = [];
  let missingCount = 0;
  let totalEvaluatedSpan = 0;
  let gapStartMs = null;
  let gapMetricsSet = new Set();

  const classifyMissingAt = (minuteIso) => {
    const missing = [];
    if (requestMinuteSet && !requestMinuteSet.has(minuteIso)) missing.push("requests");
    if (errorMinuteSet && errorMinuteSet.size > 0 && !errorMinuteSet.has(minuteIso)) missing.push("errors");
    if (latencyMinuteSet && latencyMinuteSet.size > 0 && !latencyMinuteSet.has(minuteIso)) missing.push("latency");
    return missing.length ? missing : ["requests"];
  };

  for (let ts = effectiveStartMs; ts <= endMs; ts += 60000) {
    totalEvaluatedSpan += 1;
    const minuteIso = new Date(ts).toISOString();
    const hasServiceSample = observedMinuteSet.has(minuteIso);
    const hasPartialMetricGap =
      hasServiceSample &&
      ((requestMinuteSet && !requestMinuteSet.has(minuteIso)) ||
        (latencyMinuteSet && latencyMinuteSet.size > 0 && !latencyMinuteSet.has(minuteIso)));

    if (!hasServiceSample || hasPartialMetricGap) {
      if (!hasServiceSample) missingCount += 1;
      if (gapStartMs === null) {
        gapStartMs = ts;
        gapMetricsSet = new Set(classifyMissingAt(minuteIso));
      } else {
        for (const m of classifyMissingAt(minuteIso)) gapMetricsSet.add(m);
      }
    } else if (gapStartMs !== null) {
      const gapEndMs = ts - 60000;
      const dur = Math.round((gapEndMs - gapStartMs) / 60000) + 1;
      if (dur >= minGapMinutes) {
        const sIso = new Date(gapStartMs).toISOString();
        const eIso = new Date(gapEndMs).toISOString();
        const isEntire = !observedMinuteSet.has(sIso);
        gaps.push({
          start_utc: sIso,
          end_utc: eIso,
          start_bst: toBstIso(sIso),
          end_bst: toBstIso(eIso),
          start_bst_label: toBstLabel(sIso),
          end_bst_label: toBstLabel(eIso),
          duration_minutes: dur,
          scope: isEntire ? "ENTIRE_SERVICE" : "METRIC_SPECIFIC",
          missing_metrics: [...gapMetricsSet],
        });
      }
      gapStartMs = null;
      gapMetricsSet = new Set();
    }
  }

  if (gapStartMs !== null) {
    const dur = Math.round((endMs - gapStartMs) / 60000) + 1;
    if (dur >= minGapMinutes) {
      const sIso = new Date(gapStartMs).toISOString();
      const eIso = new Date(endMs).toISOString();
      gaps.push({
        start_utc: sIso,
        end_utc: eIso,
        start_bst: toBstIso(sIso),
        end_bst: toBstIso(eIso),
        start_bst_label: toBstLabel(sIso),
        end_bst_label: toBstLabel(eIso),
        duration_minutes: dur,
        scope: !observedMinuteSet.has(sIso) ? "ENTIRE_SERVICE" : "METRIC_SPECIFIC",
        missing_metrics: [...gapMetricsSet],
      });
    }
  }

  const lastGap = gaps[gaps.length - 1] || null;
  const trailingGapActive = Boolean(lastGap && new Date(lastGap.end_utc).getTime() >= endMs - 60000);
  const lastObsIso = sortedObserved[sortedObserved.length - 1];

  let noDataAlert;
  if (trailingGapActive) {
    noDataAlert = {
      status: "FIRING",
      code: "NO_DATA",
      severity: "critical",
      reason: `Active scrape gap detected since ${lastGap.start_bst_label} (${lastGap.duration_minutes}m missing; scope: ${lastGap.scope}).`,
      active_gap_minutes: lastGap.duration_minutes,
      recovered_at_utc: null,
      recovered_at_bst: null,
    };
  } else if (gaps.length > 0) {
    noDataAlert = {
      status: "RECOVERED",
      code: "NO_DATA_RECOVERED",
      severity: "info",
      reason: `Telemetry resumed at ${toBstLabel(lastObsIso)} after ${gaps.length} historical scrape gap(s).`,
      active_gap_minutes: 0,
      recovered_at_utc: lastObsIso,
      recovered_at_bst: toBstIso(lastObsIso),
    };
  } else {
    noDataAlert = {
      status: "OK",
      code: "HEALTHY",
      severity: "healthy",
      reason: `Continuous telemetry observed across ${observedMinuteSet.size} one-minute interval(s).`,
      active_gap_minutes: 0,
      recovered_at_utc: null,
      recovered_at_bst: null,
    };
  }

  const observedInWindow = observedMinuteSet.size;
  const coveragePct =
    totalEvaluatedSpan > 0
      ? Number(((observedInWindow / totalEvaluatedSpan) * 100).toFixed(2))
      : 0;

  return {
    total_intervals: count,
    evaluated_span_minutes: totalEvaluatedSpan,
    observed_intervals: observedInWindow,
    missing_intervals: missingCount,
    coverage_percentage: Math.min(100, coveragePct),
    gaps,
    no_data_alert: noDataAlert,
  };
}
