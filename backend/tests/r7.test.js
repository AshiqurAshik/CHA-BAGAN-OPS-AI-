import test from "node:test";
import assert from "node:assert/strict";
import app from "../app.js";
import { ingestLogs, ingestMetrics, ingestTraces } from "../services/telemetryService.js";
import { sql } from "../config/neon.js";

test("R7-T1: Malformed payloads are rejected safely (400)", async () => {
  const m = await ingestMetrics({});
  const l = await ingestLogs({});
  const t = await ingestTraces({});
  assert.equal(m.status, 400);
  assert.equal(l.status, 400);
  assert.equal(t.status, 400);
});

test("R7-T2: OTLP HTTP JSON ingestion persists metrics, logs, and parent-child traces with DEMO/LIVE isolation", async () => {
  const srv = app.listen(0);
  const traceId = `r7trace${Date.now()}`;
  const scenarioId = `R7T_${String(Date.now()).slice(-6)}`;

  try {
    const base = `http://localhost:${srv.address().port}/api/telemetry`;
    const nowNano = String(BigInt(Date.now()) * 1000000n);

    // 1. OTLP Metrics
    const mRes = await fetch(`${base}/v1/metrics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceMetrics: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "payments-api" } },
                { key: "deployment.environment", value: { stringValue: scenarioId } },
                { key: "service.instance.id", value: { stringValue: "pod-1" } },
              ],
            },
            scopeMetrics: [
              {
                metrics: [
                  {
                    name: "http_requests_total",
                    sum: { dataPoints: [{ asInt: 42, startTimeUnixNano: nowNano, timeUnixNano: nowNano }] },
                  },
                ],
              },
            ],
          },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(mRes.success, true);
    assert.equal(mRes.data.accepted, 1);

    // 2. OTLP Logs + Unknown service
    const lRes = await fetch(`${base}/v1/logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "unknown-svc-xyz" } },
                { key: "deployment.environment", value: { stringValue: scenarioId } },
              ],
            },
            scopeLogs: [
              {
                logRecords: [
                  { timeUnixNano: nowNano, severityText: "ERROR", body: { stringValue: "Test failure" }, traceId },
                ],
              },
            ],
          },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(lRes.success, true);
    assert.equal(lRes.data.accepted, 1);

    // 3. OTLP Traces (parent + child span) + duplicate delivery
    const traceBody = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "gateway-edge" } },
              { key: "deployment.environment", value: { stringValue: scenarioId } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                { traceId, spanId: "span-root", name: "GET /checkout", startTimeUnixNano: nowNano, endTimeUnixNano: nowNano, status: { code: "OK" } },
                { traceId, spanId: "span-child", parentSpanId: "span-root", name: "POST /pay", startTimeUnixNano: nowNano, endTimeUnixNano: nowNano, status: { code: "ERROR" } },
              ],
            },
          ],
        },
      ],
    };
    const tRes1 = await fetch(`${base}/v1/traces`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(traceBody) }).then((r) => r.json());
    const tRes2 = await fetch(`${base}/v1/traces`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(traceBody) }).then((r) => r.json());
    assert.equal(tRes1.data.accepted, 2);
    assert.equal(tRes2.data.accepted, 2);

    // 4. Query APIs + verify parent/child + unknown service + pagination
    const tracesGet = await fetch(`${base}/traces/${traceId}?scenarioId=${scenarioId}`).then((r) => r.json());
    assert.equal(tracesGet.data.length, 2);
    const child = tracesGet.data.find((s) => s.span_id === "span-child");
    assert.equal(child.parent_span_id, "span-root");

    const logsGet = await fetch(`${base}/logs?scenarioId=${scenarioId}&limit=10`).then((r) => r.json());
    assert.equal(logsGet.data.length, 1);
    assert.equal(logsGet.data[0].service_name, "unknown-svc-xyz");
    assert.equal(logsGet.data[0].service_id, null);

    // LIVE isolation check
    const liveTraces = await fetch(`${base}/traces/${traceId}?scenarioId=LIVE`).then((r) => r.json());
    assert.equal(liveTraces.data.length, 0);

    // Status & Collector reachability check
    const statusRes = await fetch(`${base}/status?scenarioId=${scenarioId}`).then((r) => r.json());
    assert.equal(statusRes.success, true);
    assert.ok(["CONNECTED", "UNAVAILABLE"].includes(statusRes.data.collector.status));

    // Operational events & resolved incidents overview (R7 dashboard integration)
    const opsRes = await fetch(`${base}/operations`).then((r) => r.json());
    assert.equal(opsRes.success, true);
    assert.ok(Array.isArray(opsRes.data.execution_events));
    assert.ok(Array.isArray(opsRes.data.resolved_incidents));
  } finally {
    srv.close();
    // Clean up only the ephemeral R7 test scenario rows
    await sql.query(`DELETE FROM metric_series WHERE labels->>'scenario_id' = $1`, [scenarioId]);
    await sql.query(`DELETE FROM log_lines WHERE scenario_id = $1`, [scenarioId]);
    await sql.query(`DELETE FROM trace_spans WHERE scenario_id = $1`, [scenarioId]);
  }
});
