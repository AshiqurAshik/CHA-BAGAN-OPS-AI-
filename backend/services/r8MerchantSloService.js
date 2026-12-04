import { computeCounterDeltasWithResets } from "./r8CounterResetService.js";

function isRequestMetric(name) {
  const n = String(name || "").toLowerCase();
  return (
    n === "requests_total" ||
    n === "http_server_requests_total" ||
    n === "http_requests_total" ||
    n === "interval_requests"
  );
}

function isErrorMetric(name) {
  const n = String(name || "").toLowerCase();
  return (
    n === "errors_total" ||
    n === "http_server_errors_total" ||
    n === "http_errors_total" ||
    n === "interval_errors"
  );
}

/**
 * Evaluate independent per-merchant SLIs from metric_series (`labels.merchant_id`)
 * and trace_spans (`attributes.merchant_id`).
 * Never lets a healthy aggregate mask a failing merchant (e.g. M-1007 failing at 100%).
 */
export function evaluateMerchantSlos({
  metricSeries = [],
  traceSpans = [],
  objective = 99.9,
  merchantFilter = null,
}) {
  const merchantMetrics = metricSeries.filter((m) => m.labels?.merchant_id);
  const { deltas, resets } = computeCounterDeltasWithResets(merchantMetrics);

  const byMerchant = new Map();
  const ensure = (id) => {
    if (!byMerchant.has(id)) {
      byMerchant.set(id, {
        merchant_id: id,
        total_requests: 0,
        failed_requests: 0,
        successful_requests: 0,
        minuteMap: new Map(),
        source: "metrics",
      });
    }
    return byMerchant.get(id);
  };

  for (const d of deltas) {
    if (!d.merchant_id) continue;
    if (merchantFilter && d.merchant_id !== merchantFilter) continue;
    const entry = ensure(d.merchant_id);

    if (isRequestMetric(d.metric_name)) {
      entry.total_requests += d.delta;
      const cur = entry.minuteMap.get(d.minute_utc) || { req: 0, err: 0 };
      cur.req += d.delta;
      entry.minuteMap.set(d.minute_utc, cur);
    } else if (isErrorMetric(d.metric_name)) {
      entry.failed_requests += d.delta;
      const cur = entry.minuteMap.get(d.minute_utc) || { req: 0, err: 0 };
      cur.err += d.delta;
      entry.minuteMap.set(d.minute_utc, cur);
    }
  }

  // Also include trace_spans with merchant_id if no metric_series exist for that merchant
  for (const sp of traceSpans) {
    const mId = sp.attributes?.merchant_id;
    if (!mId) continue;
    if (merchantFilter && mId !== merchantFilter) continue;
    const existing = byMerchant.get(mId);
    if (existing && existing.source === "metrics" && existing.total_requests > 0) continue;

    const entry = ensure(mId);
    entry.source = "traces";
    entry.total_requests += 1;
    if (String(sp.status_code || "").toUpperCase() === "ERROR") {
      entry.failed_requests += 1;
    }
  }

  const merchants = [];
  for (const entry of byMerchant.values()) {
    const total = Math.round(entry.total_requests);
    const failed = Math.min(total, Math.round(entry.failed_requests));
    const successful = Math.max(0, total - failed);
    const sli = total > 0 ? Number(((successful / total) * 100).toFixed(4)) : null;
    const errorRate = total > 0 ? Number(((failed / total) * 100).toFixed(4)) : null;
    const meetsSlo = sli !== null ? sli >= Number(objective) : null;

    let goodSlices = 0;
    for (const { req, err } of entry.minuteMap.values()) {
      if (req <= 0) continue;
      const sliceSli = ((req - Math.min(req, err)) / req) * 100;
      if (sliceSli >= Number(objective)) goodSlices += 1;
    }
    const totalSlices = [...entry.minuteMap.values()].filter((v) => v.req > 0).length;

    merchants.push({
      merchant_id: entry.merchant_id,
      total_requests: total,
      successful_requests: successful,
      failed_requests: failed,
      sli_percentage: sli,
      error_rate_percentage: errorRate,
      meets_slo: meetsSlo,
      status: total === 0 ? "NO_DATA" : meetsSlo ? "HEALTHY" : "BREACHING",
      timeslices: {
        observed_slices: totalSlices,
        good_slices: goodSlices,
        sli_percentage: totalSlices > 0 ? Number(((goodSlices / totalSlices) * 100).toFixed(2)) : sli,
      },
      source: entry.source,
    });
  }

  merchants.sort((a, b) => (a.sli_percentage ?? 101) - (b.sli_percentage ?? 101));

  return {
    merchants,
    breaching_merchants: merchants.filter((m) => m.status === "BREACHING"),
    resets,
  };
}
