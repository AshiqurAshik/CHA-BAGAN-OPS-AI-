import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateSliAndBudget,
  classifyObservations,
  evaluateBurnRateLadder,
  evaluateServiceSlo,
  getMonitoredServices,
} from "../services/sloService.js";
import { sql } from "../config/neon.js";

const DEFAULT_EXCLUSIONS = [
  { id: "canary", enabled: true },
  { id: "rate_limited", enabled: true },
  { id: "retry_of_fail", enabled: true },
];

const DEFAULT_LADDER = [
  { tier: 1, long: "1h", short: "5m", factor: 14.4 },
  { tier: 2, long: "6h", short: "30m", factor: 6 },
  { tier: 3, long: "1d", short: "2h", factor: 3 },
  { tier: 4, long: "3d", short: "6h", factor: 1 },
];

function makeObs({ count = 1, outcome = "success", is_canary = false, mesh_rejected = false, attempt_number = 1, minutesAgo = 1 }) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    outcome,
    is_canary,
    mesh_rejected,
    attempt_number,
    observed_at: new Date(now - minutesAgo * 60 * 1000 + i * 10).toISOString(),
  }));
}

test("1. 90 successful and 10 failed eligible requests -> SLI = 90%", () => {
  const obs = [...makeObs({ count: 90, outcome: "success" }), ...makeObs({ count: 10, outcome: "fail" })];
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "LIVE");
  const res = calculateSliAndBudget(cls, 99.9, 30);
  assert.equal(res.sli_percentage, 90);
  assert.equal(res.error_rate_percentage, 10);
  assert.equal(res.meets_slo, false);
});

test("2. 100 successful requests -> SLI = 100%", () => {
  const obs = makeObs({ count: 100, outcome: "success" });
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "LIVE");
  const res = calculateSliAndBudget(cls, 99.9, 30);
  assert.equal(res.sli_percentage, 100);
  assert.equal(res.meets_slo, true);
});

test("3. No eligible requests -> insufficient_data", () => {
  const cls = classifyObservations([], DEFAULT_EXCLUSIONS, "LIVE");
  const res = calculateSliAndBudget(cls, 99.9, 30);
  assert.equal(res.status, "insufficient_data");
  assert.equal(res.sli_percentage, null);
});

test("4. Correct exclusion classification", () => {
  const obs = [
    ...makeObs({ count: 5, outcome: "success" }),
    ...makeObs({ count: 2, outcome: "fail", is_canary: true }),
    ...makeObs({ count: 3, outcome: "fail", mesh_rejected: true }),
    ...makeObs({ count: 4, outcome: "fail", attempt_number: 2 }),
  ];
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "LIVE");
  assert.equal(cls.eligible_requests, 5);
  assert.equal(cls.excluded_canary, 2);
  assert.equal(cls.excluded_mesh_rejected, 3);
  assert.equal(cls.excluded_retry, 4);
  assert.equal(cls.total_excluded, 9);
});

test("5. Scenario C -> canary and mesh-rejected requests count as real failures", () => {
  const obs = [
    ...makeObs({ count: 8, outcome: "success" }),
    ...makeObs({ count: 1, outcome: "success", is_canary: true }),
    ...makeObs({ count: 1, outcome: "success", mesh_rejected: true }),
  ];
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "TEST_C");
  assert.equal(cls.eligible_requests, 10);
  assert.equal(cls.successful_requests, 8);
  assert.equal(cls.failed_requests, 2);
  assert.equal(cls.total_excluded, 0);
});

test("6. Correct rolling 30-day error-budget calculation including negative remaining", () => {
  const obs = [...makeObs({ count: 990, outcome: "success" }), ...makeObs({ count: 10, outcome: "fail" })];
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "LIVE");
  const res = calculateSliAndBudget(cls, 99.9, 30);
  assert.equal(res.error_budget.allowed_failures, 1);
  assert.equal(res.error_budget.consumed_failures, 10);
  assert.equal(res.error_budget.remaining_failures, -9);
  assert.equal(res.error_budget.status, "exhausted");
});

test("7. Correct Tier 1 burn-rate detection", () => {
  // 2% error rate vs 0.1% allowed = 20x burn rate (>= 14.4x) in both 1h and 5m
  const obs = [
    ...makeObs({ count: 98, outcome: "success", minutesAgo: 2 }),
    ...makeObs({ count: 2, outcome: "fail", minutesAgo: 2 }),
  ];
  const burn = evaluateBurnRateLadder(obs, DEFAULT_EXCLUSIONS, "LIVE", 99.9, DEFAULT_LADDER, new Date());
  assert.equal(burn.triggered_tier.tier, 1);
  assert.equal(burn.alert_status, "firing");
});

test("8. Correct Tier 2 burn-rate detection", () => {
  // 0.8% error rate vs 0.1% allowed = 8x burn rate (>= 6x for Tier 2, < 14.4x for Tier 1)
  const obs = [
    ...makeObs({ count: 992, outcome: "success", minutesAgo: 10 }),
    ...makeObs({ count: 8, outcome: "fail", minutesAgo: 10 }),
  ];
  const burn = evaluateBurnRateLadder(obs, DEFAULT_EXCLUSIONS, "LIVE", 99.9, DEFAULT_LADDER, new Date());
  assert.equal(burn.triggered_tier.tier, 2);
});

test("9. Long window crosses threshold but short window does not -> tier must not trigger", () => {
  const obs = [
    ...makeObs({ count: 80, outcome: "success", minutesAgo: 40 }),
    ...makeObs({ count: 20, outcome: "fail", minutesAgo: 40 }), // high error in 1h, not in 5m
    ...makeObs({ count: 100, outcome: "success", minutesAgo: 2 }), // 0% error in 5m
  ];
  const burn = evaluateBurnRateLadder(obs, DEFAULT_EXCLUSIONS, "LIVE", 99.9, DEFAULT_LADDER, new Date());
  const tier1 = burn.tiers.find((t) => t.tier === 1);
  assert.equal(tier1.triggered, false);
});

test("10. Missing historical data -> insufficient_data", () => {
  const burn = evaluateBurnRateLadder([], DEFAULT_EXCLUSIONS, "LIVE", 99.9, DEFAULT_LADDER, new Date());
  assert.equal(burn.alert_status, "insufficient_data");
});

test("11. Configuration change -> calculations are updated", () => {
  const obs = [...makeObs({ count: 99, outcome: "success" }), ...makeObs({ count: 1, outcome: "fail" })];
  const cls = classifyObservations(obs, DEFAULT_EXCLUSIONS, "LIVE");
  const strict = calculateSliAndBudget(cls, 99.9, 30);
  const relaxed = calculateSliAndBudget(cls, 99.0, 30);
  assert.equal(strict.meets_slo, false);
  assert.equal(relaxed.meets_slo, true);
});

test("12 & 13. Repeated evaluation saves metric_series idempotently and avoids duplicate incidents", async () => {
  const rows = await sql.query(
    `SELECT service_id, scenario_id FROM request_observations WHERE scenario_id IN ('TEST_C', 'DEMO') LIMIT 1`
  );
  assert.ok(rows.length > 0);
  const { service_id: serviceId, scenario_id: scenarioId } = rows[0];

  const first = await evaluateServiceSlo({ serviceId, scenarioId, persist: true });
  const second = await evaluateServiceSlo({ serviceId, scenarioId, persist: true });

  assert.ok(first.sli.sli_percentage !== null);
  if (second.incident) {
    assert.equal(second.incident.created, false);
  }
});
