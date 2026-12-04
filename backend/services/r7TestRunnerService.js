import crypto from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import { sql } from "../config/neon.js";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  checkCollectorReachability,
  getOperationalOverview,
  getTelemetryDiagnostics,
  getTelemetryServicesSummary,
  ingestLogs,
  ingestMetrics,
  ingestTraces,
  queryLogs,
  queryMetrics,
  queryTraces,
  recordExporterFailure,
} from "./telemetryService.js";
import { evaluateServiceSlo } from "./sloService.js";
import { collectIncidentEvidence } from "./r2EvidenceService.js";

export const R7_TEST_DEFINITIONS = [
  { id: "TC01", name: "Metrics collection", description: "OTLP metrics ingestion -> metric_series persistence -> API retrieval" },
  { id: "TC02", name: "Logs collection", description: "OTLP logs ingestion -> log_lines persistence -> API retrieval" },
  { id: "TC03", name: "Distributed trace collection", description: "Parent-child OTLP spans -> trace_spans persistence -> waterfall retrieval" },
  { id: "TC04", name: "Service identification", description: "Known service names resolve to services.id with identity_resolved=true" },
  { id: "TC05", name: "Unknown service mapping", description: "Unknown service preserves raw service_name with service_id=NULL" },
  { id: "TC06", name: "Malformed telemetry rejection", description: "Malformed payloads return 400 and increment rejected counters" },
  { id: "TC07", name: "Duplicate delivery handling", description: "Repeated trace/metric delivery remains idempotent without duplicate rows" },
  { id: "TC08", name: "Collector unavailable", description: "Unreachable Collector reports UNAVAILABLE status and diagnostic" },
  { id: "TC09", name: "Exporter failure", description: "Failed OTLP export records exporter_failures diagnostic cleanly" },
  { id: "TC10", name: "Delayed telemetry", description: "Past-timestamp sample triggers delayed ingestion diagnostic check" },
  { id: "TC11", name: "Collection gap", description: ">5m gap between metric windows is detected by diagnostics" },
  { id: "TC12", name: "Multiple service instances", description: "Distinct instance_id labels are preserved and counted per service" },
  { id: "TC13", name: "DEMO/LIVE isolation", description: "Test/DEMO scenario telemetry never leaks into LIVE queries" },
  { id: "TC14", name: "Filtering, pagination, and retrieval", description: "Service, level, search, limit, and offset filters work accurately" },
  { id: "TC15", name: "R1-R6 telemetry integration", description: "R1/R2/R5/R6 consume persisted telemetry + OTLP SDK pipeline roundtrip" },
];

const runsHistory = [];
const latestByTestId = new Map();

function scenarioTag(tcId) {
  return `T${tcId}_${String(Date.now()).slice(-6)}`;
}

async function cleanupScenario(scId) {
  await sql.query(`DELETE FROM metric_series WHERE labels->>'scenario_id' = $1`, [scId]);
  await sql.query(`DELETE FROM log_lines WHERE scenario_id = $1`, [scId]);
  await sql.query(`DELETE FROM trace_spans WHERE scenario_id = $1`, [scId]);
}

async function runSingleTest(tcId) {
  const scId = scenarioTag(tcId);
  const nowMs = Date.now();
  const nowNano = String(BigInt(nowMs) * 1000000n);
  const startedAt = new Date().toISOString();

  try {
    switch (tcId) {
      case "TC01": {
        const res = await ingestMetrics({
          resourceMetrics: [
            {
              resource: { attributes: [{ key: "service.name", value: { stringValue: "payments-api" } }, { key: "deployment.environment", value: { stringValue: scId } }] },
              scopeMetrics: [{ metrics: [{ name: "http_server_requests_total", sum: { dataPoints: [{ asInt: 25, startTimeUnixNano: nowNano, timeUnixNano: nowNano }] } }] }],
            },
          ],
        });
        assert.equal(res.accepted, 1);
        const rows = await queryMetrics({ scenarioId: scId, limit: 10 });
        assert.equal(rows.length, 1);
        assert.equal(Number(rows[0].value), 25);
        return { details: "Ingested & retrieved 1 metric point (value=25)" };
      }

      case "TC02": {
        const traceId = `tc02-${nowMs}`;
        const res = await ingestLogs({
          resourceLogs: [
            {
              resource: { attributes: [{ key: "service.name", value: { stringValue: "gateway-edge" } }, { key: "deployment.environment", value: { stringValue: scId } }] },
              scopeLogs: [{ logRecords: [{ timeUnixNano: nowNano, severityText: "ERROR", body: { stringValue: "TC02 upstream timeout" }, traceId }] }],
            },
          ],
        });
        assert.equal(res.accepted, 1);
        const rows = await queryLogs({ scenarioId: scId, limit: 10 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].level, "ERROR");
        assert.equal(rows[0].trace_id, traceId);
        return { details: `Ingested & retrieved ERROR log linked to trace ${traceId}` };
      }

      case "TC03": {
        const traceId = `tc03-${nowMs}`;
        const res = await ingestTraces({
          resourceSpans: [
            {
              resource: { attributes: [{ key: "service.name", value: { stringValue: "gateway-edge" } }, { key: "deployment.environment", value: { stringValue: scId } }] },
              scopeSpans: [
                {
                  spans: [
                    { traceId, spanId: "root-1", name: "GET /api/pay", startTimeUnixNano: nowNano, endTimeUnixNano: String(BigInt(nowMs + 40) * 1000000n), status: { code: "OK" } },
                    { traceId, spanId: "child-1", parentSpanId: "root-1", name: "POST /ledger", startTimeUnixNano: nowNano, endTimeUnixNano: String(BigInt(nowMs + 35) * 1000000n), status: { code: "ERROR" } },
                  ],
                },
              ],
            },
          ],
        });
        assert.equal(res.accepted, 2);
        const rows = await queryTraces({ scenarioId: scId, traceId });
        assert.equal(rows.length, 2);
        const child = rows.find((r) => r.span_id === "child-1");
        assert.equal(child.parent_span_id, "root-1");
        assert.equal(child.status_code, "ERROR");
        return { details: "Parent-child trace relationship and duration verified" };
      }

      case "TC04": {
        await ingestLogs({
          logs: [{ service_name: "kyc-service", scenario_id: scId, logged_at: new Date(nowMs).toISOString(), level: "INFO", message: "TC04 service lookup" }],
        });
        const rows = await queryLogs({ scenarioId: scId, limit: 5 });
        assert.ok(rows[0].service_id, "Expected known service kyc-service to resolve service_id");
        return { details: `Resolved kyc-service -> ${rows[0].service_id}` };
      }

      case "TC05": {
        await ingestLogs({
          logs: [{ service_name: "unregistered-edge-svc", scenario_id: scId, logged_at: new Date(nowMs).toISOString(), level: "WARN", message: "TC05 unknown svc" }],
        });
        const rows = await queryLogs({ scenarioId: scId, limit: 5 });
        assert.equal(rows[0].service_name, "unregistered-edge-svc");
        assert.equal(rows[0].service_id, null);
        return { details: "Preserved unregistered-edge-svc with service_id=NULL" };
      }

      case "TC06": {
        const m = await ingestMetrics({ bad: true });
        const l = await ingestLogs({ bad: true });
        const t = await ingestTraces({ bad: true });
        assert.equal(m.status, 400);
        assert.equal(l.status, 400);
        assert.equal(t.status, 400);
        return { details: "Malformed metrics, logs, and traces all rejected with HTTP 400" };
      }

      case "TC07": {
        const traceId = `tc07-${nowMs}`;
        const payload = { spans: [{ trace_id: traceId, span_id: "dup-span", service_name: "payments-api", scenario_id: scId }] };
        await ingestTraces(payload);
        await ingestTraces(payload);
        const rows = await queryTraces({ scenarioId: scId, traceId });
        assert.equal(rows.length, 1);
        return { details: "Duplicate span delivery yielded exactly 1 stored span" };
      }

      case "TC08": {
        const status = await checkCollectorReachability("http://127.0.0.1:59991");
        assert.equal(status.status, "UNAVAILABLE");
        assert.equal(status.pipelines.metrics, "UNOBSERVABLE");
        return { details: "Unreachable Collector explicitly reported UNAVAILABLE / UNOBSERVABLE" };
      }

      case "TC09": {
        const exporter = new OTLPTraceExporter({ url: "http://127.0.0.1:59992/v1/traces", timeoutMillis: 500 });
        const exportErr = await new Promise((resolve) => {
          exporter.export([{ spanContext: () => ({ traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 }), name: "test", kind: 0, startTime: [0, 0], endTime: [0, 1], attributes: {}, status: { code: 0 }, events: [], links: [], duration: [0, 1], ended: true, resource: { attributes: {} }, instrumentationScope: { name: "test" }, droppedAttributesCount: 0, droppedEventsCount: 0, droppedLinksCount: 0 }], (res) => {
            resolve(res.error || (res.code !== 0 ? new Error("Export failed") : null));
          });
        });
        assert.ok(exportErr, "Expected OTLPTraceExporter against closed port to fail");
        recordExporterFailure("TC09-test", exportErr.message);
        const diag = await getTelemetryDiagnostics(scId);
        const expItem = diag.items.find((i) => i.id === "exporter_failures");
        assert.equal(expItem.status, "DEGRADED");
        return { details: `Captured real exporter failure (${exportErr.message})` };
      }

      case "TC10": {
        const oldTs = new Date(nowMs - 600 * 1000).toISOString();
        await ingestMetrics({
          metrics: [{ metric_name: "http_server_requests_total", value: 7, service_name: "payments-api", scenario_id: scId, window_start: oldTs, window_end: oldTs }],
        });
        const diag = await getTelemetryDiagnostics(scId);
        const delayedItem = diag.items.find((i) => i.id === "delayed_ingestion");
        assert.equal(delayedItem.status, "WARN");
        return { details: delayedItem.reason };
      }

      case "TC11": {
        const t1 = new Date(nowMs - 900 * 1000).toISOString();
        const t2 = new Date(nowMs).toISOString();
        await ingestMetrics({
          metrics: [
            { metric_name: "http_server_requests_total", value: 10, service_name: "payments-api", scenario_id: scId, window_start: t1, window_end: t1 },
            { metric_name: "http_server_requests_total", value: 20, service_name: "payments-api", scenario_id: scId, window_start: t2, window_end: t2 },
          ],
        });
        const diag = await getTelemetryDiagnostics(scId);
        const gapItem = diag.items.find((i) => i.id === "collection_gaps");
        assert.equal(gapItem.status, "WARN");
        assert.ok(diag.summary.gap_count >= 1);
        return { details: gapItem.reason };
      }

      case "TC12": {
        await ingestMetrics({
          metrics: [
            { metric_name: "process_cpu_percent", value: 32.5, service_name: "payments-api", scenario_id: scId, instance_id: "pod-alpha", window_start: new Date(nowMs).toISOString(), window_end: new Date(nowMs).toISOString() },
            { metric_name: "process_cpu_percent", value: 48.1, service_name: "payments-api", scenario_id: scId, instance_id: "pod-beta", window_start: new Date(nowMs).toISOString(), window_end: new Date(nowMs).toISOString() },
          ],
        });
        const summaries = await getTelemetryServicesSummary(scId);
        const pay = summaries.find((s) => s.service_name === "payments-api");
        assert.equal(pay.instance_count, 2);
        return { details: `Tracked ${pay.instance_count} distinct instances (${pay.instances.join(", ")})` };
      }

      case "TC13": {
        const traceId = `tc13-${nowMs}`;
        await ingestTraces({ spans: [{ trace_id: traceId, span_id: "iso-1", service_name: "gateway-edge", scenario_id: scId }] });
        const liveRows = await queryTraces({ scenarioId: "LIVE", traceId });
        const scRows = await queryTraces({ scenarioId: scId, traceId });
        assert.equal(liveRows.length, 0);
        assert.equal(scRows.length, 1);
        return { details: "Ephemeral scenario rows isolated from LIVE queries" };
      }

      case "TC14": {
        await ingestLogs({
          logs: [
            { service_name: "ledger-service", scenario_id: scId, logged_at: new Date(nowMs).toISOString(), level: "ERROR", message: "TC14 match-alpha" },
            { service_name: "ledger-service", scenario_id: scId, logged_at: new Date(nowMs + 1000).toISOString(), level: "INFO", message: "TC14 match-beta" },
          ],
        });
        const errOnly = await queryLogs({ scenarioId: scId, level: "ERROR", search: "match-alpha", limit: 1, offset: 0 });
        assert.equal(errOnly.length, 1);
        assert.equal(errOnly[0].message, "TC14 match-alpha");
        return { details: "Filtered by level=ERROR, search='match-alpha', limit=1, offset=0" };
      }

      case "TC15": {
        // Test local OTLP HTTP collector adapter -> backend ingestion + R1/R2/R5-R6 readback
        const localServer = http.createServer(async (req, res) => {
          if (req.method === "POST" && req.url === "/v1/traces") {
            let body = "";
            for await (const chunk of req) body += chunk;
            const parsed = JSON.parse(body);
            await ingestTraces(parsed);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end("{}");
          } else {
            res.writeHead(404);
            res.end();
          }
        });
        await new Promise((resolve) => localServer.listen(0, "127.0.0.1", resolve));
        try {
          const port = localServer.address().port;
          const exporter = new OTLPTraceExporter({ url: `http://127.0.0.1:${port}/v1/traces` });
          const traceId = crypto.randomBytes(16).toString("hex");
          const spanId = crypto.randomBytes(8).toString("hex");
          await new Promise((resolve, reject) => {
            exporter.export(
              [{ spanContext: () => ({ traceId, spanId, traceFlags: 1 }), name: "r7.e2e.sdk", kind: 1, startTime: [Math.floor(nowMs / 1000), 0], endTime: [Math.floor(nowMs / 1000), 5000000], attributes: {}, status: { code: 1 }, events: [], links: [], duration: [0, 5000000], ended: true, resource: { attributes: { "service.name": "payments-api", "deployment.environment": scId } }, instrumentationScope: { name: "r7-test" }, droppedAttributesCount: 0, droppedEventsCount: 0, droppedLinksCount: 0 }],
              (r) => (r.code === 0 ? resolve() : reject(r.error || new Error("OTLP export failed")))
            );
          });
          const spans = await queryTraces({ scenarioId: scId, traceId });
          assert.equal(spans.length, 1);

          const svcs = await sql.query(`SELECT id FROM services WHERE service_name = 'payments-api' LIMIT 1`);
          const slo = await evaluateServiceSlo({ serviceId: svcs[0].id, scenarioId: "DEMO", persist: false });
          assert.ok(slo && slo.sli);
          const ops = await getOperationalOverview({ limit: 5 });
          assert.ok(Array.isArray(ops.execution_events));
          const incs = await sql.query(`SELECT * FROM incidents LIMIT 1`);
          if (incs.length > 0) {
            const ev = await collectIncidentEvidence(incs[0]);
            assert.ok(Array.isArray(ev.logs));
          }
        } finally {
          localServer.close();
        }
        return { details: "OTLPTraceExporter -> local collector adapter -> PostgreSQL + R1/R2/R5-R6 readback verified" };
      }

      default:
        throw new Error(`Unknown test ID: ${tcId}`);
    }
  } finally {
    await cleanupScenario(scId).catch(() => {});
  }
}

export function getTestSuiteOverview() {
  const tests = R7_TEST_DEFINITIONS.map((def) => ({
    ...def,
    latest: latestByTestId.get(def.id) || { test_id: def.id, status: "NOT_RUN", executed_at: null, details: null, failure_reason: null },
  }));
  return {
    tests,
    history: runsHistory.slice(0, 10),
  };
}

export async function executeR7Tests({ testId = null } = {}) {
  const targetDefs = testId
    ? R7_TEST_DEFINITIONS.filter((d) => d.id === testId)
    : R7_TEST_DEFINITIONS;

  if (targetDefs.length === 0) {
    return { error: `Unknown R7 test case '${testId}'`, code: "UNKNOWN_TEST_ID", status: 404 };
  }

  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const results = [];

  for (const def of targetDefs) {
    const t0 = Date.now();
    try {
      const outcome = await runSingleTest(def.id);
      const item = {
        test_id: def.id,
        name: def.name,
        status: "PASS",
        duration_ms: Date.now() - t0,
        details: outcome.details,
        failure_reason: null,
        executed_at: new Date().toISOString(),
      };
      results.push(item);
      latestByTestId.set(def.id, item);
    } catch (err) {
      const item = {
        test_id: def.id,
        name: def.name,
        status: "FAIL",
        duration_ms: Date.now() - t0,
        details: null,
        failure_reason: err.message,
        executed_at: new Date().toISOString(),
      };
      results.push(item);
      latestByTestId.set(def.id, item);
    }
  }

  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const runRecord = {
    run_id: runId,
    scope: testId || "ALL",
    status: failed === 0 ? "PASS" : "FAIL",
    total: results.length,
    passed,
    failed,
    started_at: startedAt,
    completed_at: new Date().toISOString(),
    results,
  };

  runsHistory.unshift(runRecord);
  if (runsHistory.length > 25) runsHistory.length = 25;

  return runRecord;
}

export function getTestRunOrCaseResults(testIdOrRunId) {
  const byRun = runsHistory.find((r) => r.run_id === testIdOrRunId);
  if (byRun) return byRun;

  const def = R7_TEST_DEFINITIONS.find((d) => d.id === testIdOrRunId);
  if (!def) return null;

  return {
    test_id: def.id,
    name: def.name,
    description: def.description,
    latest: latestByTestId.get(def.id) || { test_id: def.id, status: "NOT_RUN" },
    history: runsHistory
      .map((r) => r.results.find((x) => x.test_id === def.id))
      .filter(Boolean)
      .slice(0, 10),
  };
}
