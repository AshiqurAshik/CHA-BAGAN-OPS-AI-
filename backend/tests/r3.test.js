import test from "node:test";
import assert from "node:assert/strict";
import { classifySeverity, computeRetryAmplification } from "../services/r3Service.js";

test("R3-T01 & R3-T09: One pod crashed among 6 replicas -> SEV-2, exact pod identified", () => {
  const res = classifySeverity({
    sliResult: { error_budget: { consumed_failures: 5 } },
    burnRateResult: { triggered_tier: null },
    replicaImpact: {
      status: "ok",
      total_replicas: 6,
      healthy_replicas: 5,
      failed_replicas: 1,
      failed_pods: ["payments-api-7f8b9c-x9z2q"],
    },
  });
  assert.equal(res.severity, "SEV-2");
  assert.match(res.severity_reason, /payments-api-7f8b9c-x9z2q/);
});

test("R3-T02: User-visible failures above page threshold -> SEV-1", () => {
  const res = classifySeverity({
    sliResult: { error_rate_percentage: 12, error_budget: { consumed_failures: 9 } },
    burnRateResult: { triggered_tier: { tier: 1, short_burn_rate: 120, threshold: 14.4 } },
  });
  assert.equal(res.severity, "SEV-1");
  assert.match(res.severity_reason, /14\.4x/);
});

test("R3-T03: Internal-only failure without user-visible impact -> SEV-3", () => {
  const res = classifySeverity({
    sliResult: { error_budget: { consumed_failures: 0 } },
    burnRateResult: { triggered_tier: null },
    internalOnlyAnomaly: true,
  });
  assert.equal(res.severity, "SEV-3");
});

test("R3-T04: Retry amplification (Scenario D: 3600 failed / 32400 total, 3 attempts/failed, ~1.08x load amp)", () => {
  const res = computeRetryAmplification({
    total_attempts: 32400,
    failed_attempts: 3600,
    retry_attempts: 2400,
    failed_logical_requests: 1200,
  });
  assert.equal(res.status, "ok");
  assert.equal(res.internal_error_rate, 11.11);
  assert.equal(res.attempts_per_failed_request, 3);
  assert.equal(res.load_amplification_factor, 1.08);
});

test("R3-T05: Single route failure -> SEV-2 confined to that route", () => {
  const res = classifySeverity({
    sliResult: { error_budget: { consumed_failures: 2 } },
    burnRateResult: { triggered_tier: null },
    affectedRoutes: [{ route: "/api/v1/checkout", failed: 2, total: 50 }],
  });
  assert.equal(res.severity, "SEV-2");
  assert.match(res.severity_reason, /\/api\/v1\/checkout/);
});

test("R3-T06: Canary failure -> SEV-2 confined to canary subset", () => {
  const res = classifySeverity({
    sliResult: { error_budget: { consumed_failures: 0 } },
    burnRateResult: { triggered_tier: null },
    canaryOnly: true,
  });
  assert.equal(res.severity, "SEV-2");
  assert.match(res.severity_reason, /canary/i);
});

test("R3-T11: Missing request counters -> insufficient_data", () => {
  const res = computeRetryAmplification({ total_attempts: 0, failed_attempts: 0, retry_attempts: 0 });
  assert.equal(res.status, "insufficient_data");
  assert.equal(res.load_amplification_factor, null);
});

test("R3-T15: Every severity result includes an understandable reason", () => {
  const res = classifySeverity({
    sliResult: { error_budget: { consumed_failures: 0 } },
    burnRateResult: { triggered_tier: null },
  });
  assert.ok(typeof res.severity_reason === "string" && res.severity_reason.length > 0);
});
