/**
 * R8 Configurable Low-Traffic Guard
 * Protects aggregate burn-rate alerting from statistically tiny sample sizes
 * without suppressing genuine per-merchant failures.
 */
export function evaluateLowTrafficGuard({
  actualRequests = 0,
  minTrafficRequests = 100,
  breachingMerchants = [],
}) {
  const minThreshold = Math.max(1, Number(minTrafficRequests) || 100);
  const actual = Number(actualRequests) || 0;

  if (actual === 0) {
    return {
      status: "NO_DATA",
      triggered: true,
      suppress_aggregate_alerts: true,
      actual_requests: 0,
      min_requests_threshold: minThreshold,
      merchant_failures_preserved: breachingMerchants.length,
      reason: `No eligible requests observed (minimum traffic threshold is ${minThreshold} requests).`,
    };
  }

  if (actual < minThreshold) {
    return {
      status: "INSUFFICIENT_TRAFFIC",
      triggered: true,
      suppress_aggregate_alerts: true,
      actual_requests: actual,
      min_requests_threshold: minThreshold,
      merchant_failures_preserved: breachingMerchants.length,
      reason:
        breachingMerchants.length > 0
          ? `Aggregate request volume (${actual}) is below minimum threshold (${minThreshold}); aggregate burn-rate alerts suppressed, but ${breachingMerchants.length} failing merchant(s) remain flagged.`
          : `Aggregate request volume (${actual}) is below minimum threshold (${minThreshold}); unreliable burn-rate alerts are suppressed.`,
    };
  }

  return {
    status: "PASS",
    triggered: false,
    suppress_aggregate_alerts: false,
    actual_requests: actual,
    min_requests_threshold: minThreshold,
    merchant_failures_preserved: breachingMerchants.length,
    reason: `Aggregate traffic (${actual} requests) meets minimum guard threshold (${minThreshold}).`,
  };
}
