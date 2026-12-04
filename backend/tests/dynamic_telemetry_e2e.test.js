import test from "node:test";
import assert from "node:assert/strict";
import app from "../app.js";
import { sql } from "../config/neon.js";
import { flushTelemetryBuffer } from "../adapters/otelPersistenceAdapter.js";
import {
  computeLatencyPercentiles,
  getSharedServiceTelemetry,
  listMonitoredServices,
} from "../services/sharedTelemetryService.js";
import { evaluateServiceSlo } from "../services/sloService.js";
import { collectIncidentEvidence } from "../services/r2EvidenceService.js";
import { runBlastRadiusAssessment } from "../services/r3Service.js";
import { generateRecoveryPlan } from "../services/r4Service.js";
import { executeApprovedAction } from "../services/r5Service.js";
import { verifyIncidentRecovery } from "../services/r6VerificationService.js";
import { evaluateAdvancedSlo } from "../services/r8SloEvaluationService.js";

test("DYN-T01: computeLatencyPercentiles calculates exact quantiles and returns NO_DATA when empty", () => {
  const empty = computeLatencyPercentiles([]);
  assert.equal(empty.status, "NO_DATA");
  assert.equal(empty.p50_ms, null);
  assert.equal(empty.p95_ms, null);
  assert.equal(empty.p99_ms, null);

  const vals = Array.from({ length: 100 }, (_, i) => i + 1);
  const pct = computeLatencyPercentiles(vals);
  assert.equal(pct.status, "OK");
  assert.equal(pct.sample_count, 100);
  assert.equal(pct.p50_ms, 50);
  assert.equal(pct.p95_ms, 95);
  assert.equal(pct.p99_ms, 99);
});

test("DYN-T02..T13: End-to-end OTel HTTP instrumentation -> PostgreSQL -> R1..R8 consumption & LIVE/DEMO isolation", async () => {
  const srv = app.listen(0);
  const port = srv.address().port;
  const scId = `DYN_${String(Date.now()).slice(-6)}`;
  const scLiveCheck = `DYNL_${String(Date.now()).slice(-6)}`;

  let svcPayments = null;
  let svcGateway = null;
  let incId = null;

  try {
    // 1. Dynamic service discovery (no hardcoded IDs)
    const services = await listMonitoredServices();
    assert.ok(services.length >= 2);
    svcPayments = services.find((s) => s.service_name === "payments-api") || services[0];
    svcGateway = services.find((s) => s.service_name === "gateway-edge") || services[1];

    // 2. Hit instrumented Express endpoints with x-otel-capture=true and distinct service headers/params
    // Successful requests on gateway-edge & payments-api, plus a forced 404/error request to record >=400 log
    const req1 = await fetch(`http://localhost:${port}/api/slo/evaluate/${svcPayments.id}?scenarioId=${scId}`, {
      headers: { "x-otel-capture": "true" },
    });
    assert.equal(req1.status, 200);
    assert.ok(req1.headers.get("x-trace-id"), "Expected real OTel x-trace-id response header");

    const req2 = await fetch(`http://localhost:${port}/api/slo/services?scenarioId=${scId}`, {
      headers: { "x-otel-capture": "true" },
    });
    assert.equal(req2.status, 200);

    // Trigger 404 failed request attributed explicitly to payments-api
    const reqFail = await fetch(`http://localhost:${port}/api/nonexistent-route-for-test?scenarioId=${scId}`, {
      headers: { "x-otel-capture": "true", "x-service-name": svcPayments.service_name },
    });
    assert.equal(reqFail.status, 404);

    // Trigger an explicit 500-class error metric + cumulative failure via R7 OTLP v1/metrics on payments-api
    const nowIso = new Date().toISOString();
    await fetch(`http://localhost:${port}/api/telemetry/v1/metrics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        metrics: [
          {
            metric_name: "http_server_requests_total",
            value: 100,
            service_name: svcPayments.service_name,
            scenario_id: scId,
            instance_id: "dyn-test-1",
            window_start: nowIso,
            window_end: nowIso,
          },
          {
            metric_name: "http_server_errors_total",
            value: 10,
            service_name: svcPayments.service_name,
            scenario_id: scId,
            instance_id: "dyn-test-1",
            window_start: nowIso,
            window_end: nowIso,
          },
          {
            metric_name: "http_server_duration_p95",
            value: 340,
            service_name: svcPayments.service_name,
            scenario_id: scId,
            instance_id: "dyn-test-1",
            window_start: nowIso,
            window_end: nowIso,
          },
          {
            metric_name: "http_server_duration_p50",
            value: 110,
            service_name: svcPayments.service_name,
            scenario_id: scId,
            instance_id: "dyn-test-1",
            window_start: nowIso,
            window_end: nowIso,
          },
          {
            metric_name: "http_server_duration_p99",
            value: 520,
            service_name: svcPayments.service_name,
            scenario_id: scId,
            instance_id: "dyn-test-1",
            window_start: nowIso,
            window_end: nowIso,
          },
        ],
      }),
    });

    // Flush buffered real HTTP telemetry (requests, durations, logs, OTel parent-child trace_spans) to Neon
    const flushRes = await flushTelemetryBuffer({ bypassModeCheck: true });
    assert.ok(flushRes.metrics?.accepted > 0, "Expected flushed OTel metrics");
    assert.ok(flushRes.traces?.accepted > 0, "Expected flushed OTel traces");

    // Verify shared query service sees combined real OTel + metric_series telemetry & measured latency
    const sharedPay = await getSharedServiceTelemetry({
      serviceId: svcPayments.id,
      scenarioId: scId,
      range: "all",
    });
    assert.ok(sharedPay.requests.total >= 100);
    assert.ok(sharedPay.requests.failed >= 10);
    assert.equal(sharedPay.latency.status, "OK");
    assert.ok(sharedPay.latency.p95_ms > 0);
    assert.ok(sharedPay.trace_count >= 1);

    // 5. R1 consumes shared metrics + latency objective
    const r1Eval = await evaluateServiceSlo({
      serviceId: svcPayments.id,
      scenarioId: scId,
      persist: false,
      latencyObjectiveMs: 200,
    });
    assert.equal(r1Eval.telemetry_source, "metric_series");
    assert.ok(r1Eval.classification.eligible_requests >= 100);
    assert.equal(r1Eval.latency.meets_slo, false);
    assert.equal(r1Eval.latency.status, "BREACHING");

    // 7 & 9 & 11. R7 status (Collector unavailable degraded label), services (Reg/Instr/Reporting), routes
    const r7Status = await fetch(`http://localhost:${port}/api/telemetry/status?scenarioId=${scId}`).then((r) => r.json());
    assert.equal(r7Status.success, true);
    assert.ok(["UNAVAILABLE", "CONNECTED"].includes(r7Status.data.collector.status));
    if (r7Status.data.collector.status === "UNAVAILABLE") {
      assert.equal(r7Status.data.pipeline_mode, "DEGRADED_DIRECT_INGEST");
      assert.equal(r7Status.data.collector.degraded_mode, true);
    }

    const r7Services = await fetch(`http://localhost:${port}/api/telemetry/services?scenarioId=${scId}`).then((r) => r.json());
    const paySvcRow = r7Services.data.find((s) => s.id === svcPayments.id);
    assert.equal(paySvcRow.registered, true);
    assert.equal(paySvcRow.instrumented, true);
    assert.equal(paySvcRow.actively_reporting, true);
    assert.ok(paySvcRow.latency_p95 !== null);

    const r7Routes = await fetch(`http://localhost:${port}/api/telemetry/routes?scenarioId=${scId}`).then((r) => r.json());
    assert.equal(r7Routes.success, true);
    assert.ok(r7Routes.data.length >= 1, "Expected route-level OTel metrics");

    // Create temporary isolated incident in scId to verify R2 -> R3 -> R4 -> R5 -> R6 integration
    const [inc] = await sql.query(
      `INSERT INTO incidents (service_id, title, summary, severity, status, attributed_cause, detected_at)
       VALUES ($1, $2, 'Dynamic telemetry E2E incident', 'SEV-2', 'DETECTED', $3::jsonb, NOW())
       RETURNING id`,
      [
        svcPayments.id,
        `DYN E2E (${scId})`,
        JSON.stringify({ scenario_id: scId, investigation_status: "ATTRIBUTED", type: "pool_overflow" }),
      ]
    );
    incId = inc.id;

    // 6. R2 retrieves real logs, traces, latency onset, and signal diagnostics
    const evidence = await collectIncidentEvidence({
      id: incId,
      service_id: svcPayments.id,
      service_name: svcPayments.service_name,
      title: `DYN E2E (${scId})`,
      attributed_cause: { scenario_id: scId },
      detected_at: new Date().toISOString(),
    });
    assert.ok(evidence.metrics.length > 0);
    assert.ok(evidence.logs.length > 0);
    assert.ok(evidence.traces.length > 0);
    assert.equal(evidence.latency_analysis.status, "OK");

    // 7. R3 evaluates real service & route latency impact
    const br = await runBlastRadiusAssessment(incId, { persist: true });
    assert.equal(br.assessment_status, "completed");
    assert.ok(["OK", "OBSERVED", "HEALTHY", "BREACHING"].includes(br.latency_impact.status));
    assert.ok(br.affected_services[0].latency_p95_ms !== null);

    // R4 includes live telemetry_context (availability/latency/both)
    const plan = await generateRecoveryPlan(incId, { force: true });
    assert.ok(plan.actions.telemetry_context);
    assert.equal(plan.actions.telemetry_context.impact_dimension, "BOTH");
    await sql.query(`UPDATE remediation_plans SET approval_state = 'APPROVED' WHERE id = $1`, [plan.id]);

    // R5 captures telemetry before & after + trace correlation without requiring cluster mutation on latency alone
    const r5Res = await executeApprovedAction(incId, {
      plan_id: plan.id,
      action_id: `act-${plan.ladder_level}`,
      action: "roll_back",
      target: plan.actions.recommended.target,
      actor: "sre-operator",
      idempotency_key: `dyn-idem-${Date.now()}`,
    });
    assert.equal(r5Res.httpStatus, 202, `R5 returned ${r5Res.httpStatus}: ${JSON.stringify(r5Res.body)}`);
    assert.ok(r5Res.body.data.outcome.telemetry_before);
    assert.ok(r5Res.body.data.outcome.telemetry_after);

    // 8. R6 verifies recovery & evaluates configured latencyObjectiveMs cleanly
    // Seed post-action healthy telemetry for this incident's scenario strictly between actionExecutedAt and now
    await new Promise((r) => setTimeout(r, 1200));
    const postTs = new Date().toISOString();
    await fetch(`http://localhost:${port}/api/telemetry/v1/metrics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        metrics: [
          { metric_name: "http_server_requests_total", value: 300, service_name: svcPayments.service_name, scenario_id: scId, instance_id: "dyn-post", window_start: postTs, window_end: postTs },
          { metric_name: "http_server_errors_total", value: 0, service_name: svcPayments.service_name, scenario_id: scId, instance_id: "dyn-post", window_start: postTs, window_end: postTs },
          { metric_name: "http_server_duration_p95", value: 85, service_name: svcPayments.service_name, scenario_id: scId, instance_id: "dyn-post", window_start: postTs, window_end: postTs },
        ],
      }),
    });

    const r6Pass = await verifyIncidentRecovery(incId, { causeRemoved: true, latencyObjectiveMs: 200 });
    assert.equal(r6Pass.decision, "RECOVERED");
    assert.equal(r6Pass.latency_recovered, true);

    // 10. R8 calculates latency SLI and availability SLI dynamically
    const r8 = await evaluateAdvancedSlo({ serviceId: svcPayments.id, scenarioId: scId, hours: 72, latencyObjectiveMs: 200 });
    assert.ok(r8.overview.overall_sli !== null);
    assert.ok(r8.latency_slo.latency_sli_percentage !== null);

    // 12. Isolation check: scId data must NEVER bleed into an unrelated isolated scenario (scLiveCheck)
    const isoShared = await getSharedServiceTelemetry({ serviceId: svcPayments.id, scenarioId: scLiveCheck, range: "all" });
    assert.equal(isoShared.requests.total, 0);
    assert.equal(isoShared.latency.status, "NO_DATA");
  } finally {
    srv.close();
    if (incId) {
      await sql.query(`DELETE FROM history_events WHERE incident_id = $1`, [incId]);
      await sql.query(`DELETE FROM remediation_plans WHERE incident_id = $1`, [incId]);
      await sql.query(`DELETE FROM incidents WHERE id = $1`, [incId]);
    }
    await sql.query(`DELETE FROM metric_series WHERE labels->>'scenario_id' = $1`, [scId]);
    await sql.query(`DELETE FROM log_lines WHERE scenario_id = $1`, [scId]);
    await sql.query(`DELETE FROM trace_spans WHERE scenario_id = $1`, [scId]);
  }
});
