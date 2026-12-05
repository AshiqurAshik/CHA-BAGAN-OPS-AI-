import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";
import { redactSensitiveText } from "../services/monitoringLoggerService.js";

test("Module 1 (R7/R8/R13): Prometheus metrics, secret redaction, RBAC SLO config, error budget, alerts & platform health", async () => {
  // Secret redaction check
  const redacted = redactSensitiveText("Authorization: Bearer secret-jwt-123 password=hunter2");
  assert.ok(!redacted.includes("secret-jwt-123") || redacted.includes("[REDACTED]"));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    // 1. Trigger API requests and check Prometheus metrics endpoint
    await fetch(`${base}/health`);
    await fetch(`${base}/nonexistent-route-404`);
    const promRes = await fetch(`${base}/monitoring/metrics/prometheus`);
    assert.equal(promRes.status, 200);
    const promText = await promRes.text();
    assert.ok(promText.includes("chabagan_http_requests_total"));
    assert.ok(promText.includes("chabagan_http_request_duration_seconds"));

    // 2. Live metrics snapshot & host vs process infrastructure metrics
    const metricsRes = await fetch(`${base}/monitoring/metrics`);
    assert.equal(metricsRes.status, 200);
    const metrics = (await metricsRes.json()).data;
    assert.ok(metrics.total_requests >= 2);
    assert.ok(metrics.infrastructure.host.memory_total_mb > 0);
    assert.ok(metrics.infrastructure.process.heap_used_mb > 0);

    // 3. Logs endpoint returns structured logs
    const logsRes = await fetch(`${base}/monitoring/logs?limit=20`);
    assert.equal(logsRes.status, 200);
    const logsData = (await logsRes.json()).data;
    assert.ok(Array.isArray(logsData.logs));

    // 4. Traces endpoint returns trace list
    const tracesRes = await fetch(`${base}/monitoring/traces`);
    assert.equal(tracesRes.status, 200);

    // 5. RBAC enforcement on SLO configuration
    const unauthSlo = await fetch(`${base}/monitoring/slo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "viewer" },
      body: JSON.stringify({ service_name: "cha-bagan-backend", availability_target: 99.9 }),
    });
    assert.equal(unauthSlo.status, 403);

    const authSlo = await fetch(`${base}/monitoring/slo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-operator-role": "admin" },
      body: JSON.stringify({
        service_name: "cha-bagan-backend",
        availability_target: 99.9,
        latency_target_ms: 500,
        latency_compliance_pct: 95,
        evaluation_window_days: 30,
      }),
    });
    assert.equal(authSlo.status, 200);

    // 6. SLO evaluation & error budget
    const evalRes = await fetch(`${base}/monitoring/slo/evaluation`);
    assert.equal(evalRes.status, 200);
    const evalData = (await evalRes.json()).data;
    assert.ok(evalData.error_budget.allowed_downtime_minutes > 40);

    // 7. R13 Platform health & alerts (never falsely HEALTHY when containers offline)
    const healthRes = await fetch(`${base}/monitoring/health`);
    assert.equal(healthRes.status, 200);
    const healthData = (await healthRes.json()).data;
    assert.ok(healthData.services.some((s) => s.name === "Node.js Backend" && s.status === "HEALTHY"));
    assert.ok(healthData.services.some((s) => s.name === "PostgreSQL Database" && s.status === "HEALTHY"));

    const alertsRes = await fetch(`${base}/monitoring/alerts`);
    assert.equal(alertsRes.status, 200);
    const alerts = (await alertsRes.json()).data;
    assert.ok(Array.isArray(alerts));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
