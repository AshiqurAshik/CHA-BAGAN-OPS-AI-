import test from "node:test";
import assert from "node:assert/strict";
import app from "../app.js";
import { sql } from "../config/neon.js";
import { computeCounterDeltasWithResets, toBstIso } from "../services/r8CounterResetService.js";
import { detectScrapeGaps } from "../services/r8ScrapeGapService.js";
import { evaluateLatencySlo } from "../services/r8LatencySloService.js";
import { evaluateMerchantSlos } from "../services/r8MerchantSloService.js";
import { evaluateLowTrafficGuard } from "../services/r8LowTrafficGuard.js";
import { evaluateFourTierAlerts } from "../services/r8AlertEvaluationService.js";
import { evaluateAdvancedSlo } from "../services/r8SloEvaluationService.js";
import { exportSloRulesYaml } from "../services/r8RuleExportService.js";
import { verifyIncidentRecovery } from "../services/r6VerificationService.js";

test("R8-T01: 4,320 one-minute intervals & BST (UTC+6) timestamp formatting", () => {
  const end = new Date("2026-12-05T00:00:00Z");
  const observed = new Set();
  for (let i = 0; i < 4320; i++) {
    observed.add(new Date(end.getTime() - i * 60000).toISOString());
  }
  const gaps = detectScrapeGaps({ observedMinuteSet: observed, windowEnd: end, totalMinutes: 4320 });
  assert.equal(gaps.total_intervals, 4320);
  assert.equal(gaps.observed_intervals, 4320);
  assert.equal(gaps.missing_intervals, 0);
  assert.equal(gaps.coverage_percentage, 100);
  assert.equal(gaps.no_data_alert.status, "OK");
  assert.equal(toBstIso("2026-12-05T00:00:00.000Z"), "2026-12-05T06:00:00.000+06:00");
});

test("R8-T02 & T03: Four-tier burn-rate evaluation & long vs short window gating", async () => {
  const ref = new Date("2026-12-05T00:00:00Z");
  // High error rate ONLY in last 5m (10% failed), healthy prior 55m (0% failed):
  // short (5m) burn rate = 100x >= 14.4, long (1h) burn rate ~ 8.33x < 14.4 -> Tier 1 MUST NOT fire!
  const buckets = [];
  for (let m = 0; m < 60; m++) {
    const ts = new Date(ref.getTime() - m * 60000).toISOString();
    buckets.push({ minute_utc: ts, requests: 100, errors: m < 5 ? 10 : 0 });
  }
  const ladder = [
    { tier: 1, long: "1h", short: "5m", factor: 14.4 },
    { tier: 2, long: "6h", short: "30m", factor: 6 },
    { tier: 3, long: "1d", short: "2h", factor: 3 },
    { tier: 4, long: "3d", short: "6h", factor: 1 },
  ];
  const res = await evaluateFourTierAlerts({
    serviceId: null,
    minuteBuckets: buckets,
    ladder,
    objective: 99.9,
    referenceTime: ref,
    persist: false,
  });
  assert.equal(res.tiers.length, 4);
  assert.equal(res.tiers[0].triggered, false);
  assert.equal(res.tiers[0].failure_cause, "SHORT_WINDOW_ONLY");
});

test("R8-T04: Counter reset detection handles multiple resets without negative deltas or artificial spikes", () => {
  const samples = [
    { metric_name: "requests_total", value: 100, labels: { instance_id: "pod-1" }, window_end: "2026-12-05T00:01:00Z" },
    { metric_name: "requests_total", value: 250, labels: { instance_id: "pod-1" }, window_end: "2026-12-05T00:02:00Z" },
    { metric_name: "requests_total", value: 40, labels: { instance_id: "pod-1" }, window_end: "2026-12-05T00:03:00Z" }, // reset #1
    { metric_name: "requests_total", value: 120, labels: { instance_id: "pod-1" }, window_end: "2026-12-05T00:04:00Z" },
    { metric_name: "requests_total", value: 15, labels: { instance_id: "pod-1" }, window_end: "2026-12-05T00:05:00Z" }, // reset #2
  ];
  const res = computeCounterDeltasWithResets(samples);
  assert.equal(res.reset_count, 2);
  assert.deepEqual(res.deltas.map((d) => d.delta), [100, 150, 40, 80, 15]);
  assert.ok(res.deltas.every((d) => d.delta >= 0));
});

test("R8-T05 & T06: Missing one-minute samples, NO_DATA alert firing during gap, and recovery upon resumption", () => {
  const end = new Date("2026-12-05T00:10:00Z");
  // Trailing gap: last 4 minutes missing -> NO_DATA FIRING
  const firingSet = new Set([
    "2026-12-05T00:01:00.000Z",
    "2026-12-05T00:02:00.000Z",
    "2026-12-05T00:03:00.000Z",
    "2026-12-05T00:04:00.000Z",
    "2026-12-05T00:05:00.000Z",
  ]);
  const firingRes = detectScrapeGaps({ observedMinuteSet: firingSet, windowEnd: end, totalMinutes: 10 });
  assert.equal(firingRes.no_data_alert.status, "FIRING");
  assert.ok(firingRes.missing_intervals >= 5);

  // Telemetry resumes at end -> RECOVERED
  const recoveredSet = new Set([...firingSet, "2026-12-05T00:09:00.000Z", "2026-12-05T00:10:00.000Z"]);
  const recoveredRes = detectScrapeGaps({ observedMinuteSet: recoveredSet, windowEnd: end, totalMinutes: 10 });
  assert.equal(recoveredRes.no_data_alert.status, "RECOVERED");
  assert.ok(recoveredRes.gaps.length >= 1);
});

test("R8-T07: Latency SLI breaches before HTTP 503 errors appear (queueing detected)", () => {
  const res = evaluateLatencySlo({
    metricSeries: [
      { metric_name: "http_server_duration_p50", value: 180, window_end: "2026-12-05T00:01:00Z" },
      { metric_name: "http_server_duration_p95", value: 420, window_end: "2026-12-05T00:01:00Z" },
      { metric_name: "http_server_duration_p99", value: 780, window_end: "2026-12-05T00:01:00Z" },
    ],
    latencyObjectiveMs: 250,
    p99ObjectiveMs: 500,
    availabilityErrorRate: 0,
  });
  assert.equal(res.status, "BREACHING");
  assert.equal(res.p50_ms, 180);
  assert.equal(res.p95_ms, 420);
  assert.equal(res.p99_ms, 780);
  assert.equal(res.queueing_detected, true);
});

test("R8-T08 & T09: Healthy aggregate with 100% failing merchant M-1007 & low-traffic guard preserves merchant failure", () => {
  const metrics = [
    { metric_name: "requests_total", value: 10000, labels: { merchant_id: "M-1001" }, window_end: "2026-12-05T00:01:00Z" },
    { metric_name: "errors_total", value: 0, labels: { merchant_id: "M-1001" }, window_end: "2026-12-05T00:01:00Z" },
    { metric_name: "requests_total", value: 50, labels: { merchant_id: "M-1007" }, window_end: "2026-12-05T00:01:00Z" },
    { metric_name: "errors_total", value: 50, labels: { merchant_id: "M-1007" }, window_end: "2026-12-05T00:01:00Z" },
  ];
  const mRes = evaluateMerchantSlos({ metricSeries: metrics, objective: 99.9 });
  const m1007 = mRes.merchants.find((m) => m.merchant_id === "M-1007");
  assert.equal(m1007.status, "BREACHING");
  assert.equal(m1007.sli_percentage, 0);
  assert.equal(m1007.failed_requests, 50);

  const lowGuard = evaluateLowTrafficGuard({
    actualRequests: 25,
    minTrafficRequests: 100,
    breachingMerchants: mRes.breaching_merchants,
  });
  assert.equal(lowGuard.status, "INSUFFICIENT_TRAFFIC");
  assert.equal(lowGuard.suppress_aggregate_alerts, true);
  assert.equal(lowGuard.merchant_failures_preserved, 1);
});

test("R8-T10..T16: Full DB + Express integration (4320-window/resets/M-1007/YAML/LIVE-DEMO isolation/R6 fallback)", async () => {
  const svcRows = await sql.query(`SELECT id, service_name FROM services WHERE service_name = 'payments-api' LIMIT 1`);
  const serviceId = svcRows[0].id;
  const scId = `R8T_${String(Date.now()).slice(-6)}`;
  const now = new Date();
  now.setUTCSeconds(0, 0);

  const srv = app.listen(0);
  try {
    // Seed isolated R8 demo/test telemetry in metric_series
    const inserts = [];
    // 10 aggregate 1-min counter samples including a counter reset at minute -3, plus latency spike (no 5xx)
    const aggReqs = [100, 200, 300, 400, 500, 600, 700, 80, 180, 280]; // cumulative with reset at index 7 (700 -> 80)
    const aggErrs = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < aggReqs.length; i++) {
      const wEnd = new Date(now.getTime() - (aggReqs.length - 1 - i) * 60000).toISOString();
      const baseLbl = { service_id: serviceId, service_name: "payments-api", scenario_id: scId, instance_id: "pod-a" };
      inserts.push(
        sql.query(
          `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('requests_total', $1, $2::jsonb, $3, $3)`,
          [aggReqs[i], JSON.stringify(baseLbl), wEnd]
        ),
        sql.query(
          `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('errors_total', $1, $2::jsonb, $3, $3)`,
          [aggErrs[i], JSON.stringify(baseLbl), wEnd]
        ),
        sql.query(
          `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('http_server_duration_p95', $1, $2::jsonb, $3, $3)`,
          [i >= 8 ? 390 : 90, JSON.stringify(baseLbl), wEnd]
        )
      );
    }

    // Merchant M-1007 (100% failure) & M-1002 (healthy)
    const tLast = now.toISOString();
    inserts.push(
      sql.query(
        `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('requests_total', 1000, $1::jsonb, $2, $2)`,
        [JSON.stringify({ service_id: serviceId, service_name: "payments-api", scenario_id: scId, merchant_id: "M-1002" }), tLast]
      ),
      sql.query(
        `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('errors_total', 0, $1::jsonb, $2, $2)`,
        [JSON.stringify({ service_id: serviceId, service_name: "payments-api", scenario_id: scId, merchant_id: "M-1002" }), tLast]
      ),
      sql.query(
        `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('requests_total', 40, $1::jsonb, $2, $2)`,
        [JSON.stringify({ service_id: serviceId, service_name: "payments-api", scenario_id: scId, merchant_id: "M-1007" }), tLast]
      ),
      sql.query(
        `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end) VALUES ('errors_total', 40, $1::jsonb, $2, $2)`,
        [JSON.stringify({ service_id: serviceId, service_name: "payments-api", scenario_id: scId, merchant_id: "M-1007" }), tLast]
      )
    );
    await sql.transaction(inserts);

    const base = `http://localhost:${srv.address().port}/api/slo/advanced/${serviceId}`;
    const full = await fetch(`${base}?scenarioId=${scId}&hours=72&latencyObjectiveMs=200`).then((r) => r.json());
    assert.equal(full.success, true);
    assert.equal(full.data.window.total_one_minute_intervals, 4320);
    assert.equal(full.data.overview.overall_sli, 100);
    assert.equal(full.data.telemetry_integrity.counter_reset_count, 1);
    assert.equal(full.data.latency_slo.queueing_detected, true);
    assert.equal(full.data.merchant_slo.hidden_failure_detected, true);
    assert.equal(full.data.merchant_slo.breaching_merchants[0].merchant_id, "M-1007");
    assert.ok(full.data.occurrences_vs_timeslices.occurrences.sli_percentage !== null);
    assert.ok(full.data.occurrences_vs_timeslices.timeslices.sli_percentage !== null);

    // LIVE isolation: scId telemetry must not show up under scenarioId=LIVE
    const liveEval = await evaluateAdvancedSlo({ serviceId, scenarioId: "LIVE", hours: 72 });
    assert.equal(liveEval.merchant_slo.merchants.some((m) => m.merchant_id === "M-1007"), false);

    // Valid YAML exports (Prometheus + OpenSLO)
    const promYamlRes = await fetch(`${base}/export?format=prometheus&download=true`);
    assert.equal(promYamlRes.status, 200);
    assert.match(promYamlRes.headers.get("content-type"), /yaml/);
    const promYaml = await promYamlRes.text();
    assert.match(promYaml, /groups:/);
    assert.match(promYaml, /slo-burn-tier-1/);
    assert.match(promYaml, /slo-burn-tier-4/);
    assert.match(promYaml, /telemetry-scrape-gap-no-data/);

    const openSloRes = await exportSloRulesYaml({ serviceId, format: "openslo" });
    assert.match(openSloRes.yaml, /apiVersion: openslo\/v1/);
    assert.match(openSloRes.yaml, /kind: SLO/);

    // Invalid UUID rejection
    const badId = await fetch(`http://localhost:${srv.address().port}/api/slo/advanced/not-a-uuid`);
    assert.equal(badId.status, 400);

    // R6 compatibility: verifyIncidentRecovery handles R8 metric_series telemetry if request_observations absent
    const tmpInc = await sql.query(
      `INSERT INTO incidents (service_id, title, summary, severity, status, detected_at)
       VALUES ($1, $2, 'R8-R6 compat test', 'SEV-2', 'VERIFYING', $3) RETURNING id`,
      [serviceId, `R8 compat (${scId})`, new Date(now.getTime() - 12 * 60000).toISOString()]
    );
    const incId = tmpInc[0].id;
    try {
      await sql.query(
        `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata, created_at)
         VALUES ($1, $2, 'action_executed', 'sre-operator', 'Executed roll_back', '{"action":"roll_back"}'::jsonb, $3)`,
        [incId, serviceId, new Date(now.getTime() - 10 * 60000).toISOString()]
      );
      const ver = await verifyIncidentRecovery(incId, { causeRemoved: true });
      assert.equal(ver.decision, "RECOVERED");
      assert.equal(ver.telemetry_source, "r8_metric_series_1m");
    } finally {
      await sql.query(`DELETE FROM history_events WHERE incident_id = $1`, [incId]);
      await sql.query(`DELETE FROM incidents WHERE id = $1`, [incId]);
    }
  } finally {
    srv.close();
    await sql.query(`DELETE FROM metric_series WHERE labels->>'scenario_id' = $1`, [scId]);
  }
});
