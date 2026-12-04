/**
 * R8 Timezone & Counter Reset Helpers
 * - Normalizes timestamps to UTC and formats Bangladesh Standard Time (UTC+6).
 * - Detects Prometheus cumulative counter resets across consecutive samples.
 */

const BST_OFFSET_MS = 6 * 60 * 60 * 1000;

export function toBstIso(input) {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  const bst = new Date(d.getTime() + BST_OFFSET_MS);
  return bst.toISOString().replace("Z", "+06:00");
}

export function toBstLabel(input) {
  const iso = toBstIso(input);
  if (!iso) return null;
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} BST`;
}

export function floorToMinuteIso(input) {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCSeconds(0, 0);
  return d.toISOString();
}

export function isRequestCounterName(name) {
  const n = String(name || "").toLowerCase();
  return (
    n === "requests_total" ||
    n === "http_server_requests_total" ||
    n === "http_requests_total" ||
    n === "interval_requests"
  );
}

export function isErrorCounterName(name) {
  const n = String(name || "").toLowerCase();
  return (
    n === "errors_total" ||
    n === "http_server_errors_total" ||
    n === "http_errors_total" ||
    n === "interval_errors"
  );
}

export function isLatencyMetricName(name) {
  const n = String(name || "").toLowerCase();
  return (
    n.includes("duration") ||
    n.includes("latency") ||
    n.includes("p50") ||
    n.includes("p95") ||
    n.includes("p99")
  );
}

export function isCumulativeCounterMetric(metricName) {
  const n = String(metricName || "").toLowerCase();
  return (
    n.endsWith("_total") ||
    n === "requests_total" ||
    n === "errors_total" ||
    n === "http_server_requests_total" ||
    n === "http_server_errors_total"
  );
}

/**
 * Given sorted metric_series samples for a single metric stream, compute per-sample
 * non-negative deltas and detect any cumulative counter resets (curr < prev).
 */
export function computeCounterDeltasWithResets(samples = []) {
  const byStream = new Map();

  for (const row of samples) {
    const labels = row.labels || {};
    const metricName = String(row.metric_name || "");
    const instanceId = labels.instance_id || "default";
    const merchantId = labels.merchant_id || "";
    const route = labels.route || "";
    const method = labels.http_method || "";
    const streamKey = `${metricName}::${instanceId}::${merchantId}::${route}::${method}`;
    if (!byStream.has(streamKey)) byStream.set(streamKey, []);
    byStream.get(streamKey).push(row);
  }

  const deltas = [];
  const resets = [];

  for (const [streamKey, streamRows] of byStream.entries()) {
    const sorted = [...streamRows].sort(
      (a, b) => new Date(a.window_end).getTime() - new Date(b.window_end).getTime()
    );
    const cumulative = isCumulativeCounterMetric(sorted[0]?.metric_name);
    let prevValue = null;

    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i];
      const currVal = Number(curr.value);
      if (Number.isNaN(currVal) || currVal < 0) continue;

      const minuteIso = floorToMinuteIso(curr.window_end);
      if (!minuteIso) continue;

      let delta = currVal;
      let resetDetected = false;

      if (cumulative) {
        if (prevValue === null) {
          // Initial cumulative reading: credit currVal only if no baseline precedes it or treat as initial increment
          delta = currVal;
        } else if (currVal < prevValue) {
          // Prometheus counter reset detected: accumulation restarted at 0 -> currVal
          resetDetected = true;
          delta = currVal;
          resets.push({
            stream: streamKey,
            metric_name: curr.metric_name,
            instance_id: curr.labels?.instance_id || "default",
            merchant_id: curr.labels?.merchant_id || null,
            previous_value: prevValue,
            new_value: currVal,
            delta_credited: delta,
            reset_at_utc: new Date(curr.window_end).toISOString(),
            reset_at_bst: toBstIso(curr.window_end),
            reset_at_bst_label: toBstLabel(curr.window_end),
          });
        } else {
          delta = currVal - prevValue;
        }
        prevValue = currVal;
      }

      deltas.push({
        minute_utc: minuteIso,
        minute_bst: toBstIso(minuteIso),
        metric_name: curr.metric_name,
        instance_id: curr.labels?.instance_id || "default",
        merchant_id: curr.labels?.merchant_id || null,
        raw_value: currVal,
        delta: Math.max(0, Number(delta)),
        reset_detected: resetDetected,
      });
    }
  }

  return {
    deltas,
    resets,
    reset_count: resets.length,
  };
}
