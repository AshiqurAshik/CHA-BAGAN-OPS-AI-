import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";
import { analyzePerformanceAndTrends } from "../services/optimizationAnalysisService.js";

test("Autonomous Optimization Engine: analysis, scoring, approval gates, execution, verification, auto-rollback & RBAC", async () => {
  // 1. Unit check: deterministic anomaly & predictive trend analysis
  const analysis = analyzePerformanceAndTrends({
    service_name: "cha-bagan-backend",
    metrics: {
      cpu_pct: 88,
      memory_used_pct: 62,
      heap_used_mb: 240,
      event_loop_pct: 76,
      avg_latency_ms: 190,
      p95_latency_ms: 460,
      p99_latency_ms: 610,
      rps: 42,
      active_requests: 6,
      error_rate_pct: 0.5,
      db_avg_latency_ms: 20,
      queue_depth: 0,
    },
    history: [
      { p95_latency_ms: 200, cpu_pct: 60, error_rate_pct: 0.2 },
      { p95_latency_ms: 280, cpu_pct: 72, error_rate_pct: 0.3 },
      { p95_latency_ms: 460, cpu_pct: 88, error_rate_pct: 0.5 },
    ],
    runtime_state: {
      service_name: "cha-bagan-backend",
      replicas: 2,
      worker_concurrency: 4,
      cpu_limit_millicores: 1000,
      memory_limit_mb: 512,
      cache_enabled: false,
      db_pool_size: 10,
    },
    slo_config: { latency_target_ms: 500 },
  });

  assert.ok(analysis.anomalies.some((a) => a.problem_type === "CPU_BOTTLENECK"));
  assert.ok(analysis.anomalies.some((a) => a.problem_type === "LATENCY_SPIKE"));
  assert.ok(analysis.predictions.length >= 1);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/optimization`;

  try {
    // 2. RBAC check: guest role rejected
    const rbacRes = await fetch(`${base}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "guest" },
      body: JSON.stringify({ service_name: "cha-bagan-backend" }),
    });
    assert.equal(rbacRes.status, 403);

    // 3. Ensure supervised mode & clear emergency stop for deterministic test
    const policyRes = await fetch(`${base}/policies`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
      body: JSON.stringify({ auto_optimization_enabled: false, emergency_stop_active: false }),
    });
    assert.equal(policyRes.status, 200);

    // 4. Trigger analysis with latency spike overrides
    const analyzeRes = await fetch(`${base}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
      body: JSON.stringify({
        service_name: "cha-bagan-backend",
        overrides: { cpu_pct: 40, p95_latency_ms: 480, avg_latency_ms: 210, error_rate_pct: 0.4 },
      }),
    });
    assert.equal(analyzeRes.status, 201);
    const analyzeData = (await analyzeRes.json()).data;
    assert.ok(analyzeData.recommendations_created.length >= 1);
    const rec = analyzeData.recommendations_created[0];
    assert.equal(rec.approval_status, "PENDING");
    assert.ok(Number(rec.decision_score) > 0);

    // 5. Approval gate: cannot execute PENDING recommendation
    const blockedExecRes = await fetch(`${base}/recommendations/${rec.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });
    assert.equal(blockedExecRes.status, 409);

    // 6. Approve -> Execute -> Idempotent re-execute -> Verify Improvement
    const approveRes = await fetch(`${base}/recommendations/${rec.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).data.approval_status, "APPROVED");

    const execRes = await fetch(`${base}/recommendations/${rec.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });
    assert.equal(execRes.status, 200);
    const execData = (await execRes.json()).data;
    assert.equal(execData.already_executed, false);
    assert.equal(execData.recommendation.execution_status, "COMPLETED");

    // Idempotency check
    const execAgainRes = await fetch(`${base}/recommendations/${rec.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });
    assert.equal(execAgainRes.status, 200);
    assert.equal((await execAgainRes.json()).data.already_executed, true);

    // Verify improved latency
    const verifyRes = await fetch(`${base}/recommendations/${rec.id}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
      body: JSON.stringify({
        post_metrics: { p95_latency_ms: 210, error_rate_pct: 0.2 },
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyData = (await verifyRes.json()).data;
    assert.equal(verifyData.verified, true);
    assert.equal(verifyData.rolled_back, false);
    assert.equal(verifyData.recommendation.verification_status, "VERIFIED_IMPROVED");

    // 7. Closed-loop regression auto-rollback test
    const analyze2Res = await fetch(`${base}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
      body: JSON.stringify({
        service_name: "payment-processor",
        overrides: { db_avg_latency_ms: 170, p95_latency_ms: 300, error_rate_pct: 0.5 },
      }),
    });
    assert.equal(analyze2Res.status, 201);
    const rec2 = (await analyze2Res.json()).data.recommendations_created[0];
    await fetch(`${base}/recommendations/${rec2.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });
    await fetch(`${base}/recommendations/${rec2.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
    });

    const regressVerifyRes = await fetch(`${base}/recommendations/${rec2.id}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "sre-operator" },
      body: JSON.stringify({
        post_metrics: { p95_latency_ms: 520, error_rate_pct: 2.5 },
      }),
    });
    assert.equal(regressVerifyRes.status, 200);
    const regressData = (await regressVerifyRes.json()).data;
    assert.equal(regressData.rolled_back, true);
    assert.equal(regressData.recommendation.execution_status, "ROLLED_BACK");

    // 8. Overview, Predictions & History endpoints
    const [overviewRes, predRes, histRes] = await Promise.all([
      fetch(`${base}/overview?service=cha-bagan-backend`),
      fetch(`${base}/predictions?service=cha-bagan-backend`),
      fetch(`${base}/history`),
    ]);
    assert.equal(overviewRes.status, 200);
    assert.equal(predRes.status, 200);
    assert.equal(histRes.status, 200);
    const histRows = (await histRes.json()).data;
    assert.ok(histRows.some((h) => h.outcome === "SUCCESS"));
    assert.ok(histRows.some((h) => h.outcome === "ROLLED_BACK"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
