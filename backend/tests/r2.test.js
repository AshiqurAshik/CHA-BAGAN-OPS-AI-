import test from "node:test";
import assert from "node:assert/strict";
import { analyzeConfigCandidates, classifyFailureMechanism, FAILURE_MECHANISMS } from "../services/r2ClassifierService.js";
import { validateAttribution } from "../services/r2ValidationService.js";
import { analyzeWithGemini } from "../adapters/geminiAdapter.js";

const baseIncident = {
  id: "inc-1",
  detected_at: "2026-12-04T12:00:00Z",
};

const baseMetric = { id: "m-1", metric_name: "sli", value: 88 };

function makeEvidence({ logs = [], traces = [], config_revisions = [], metrics = [baseMetric] }) {
  const missing_evidence = [];
  if (metrics.length === 0) missing_evidence.push("metric_series");
  if (logs.length === 0) missing_evidence.push("log_lines");
  if (traces.length === 0) missing_evidence.push("trace_spans");
  if (config_revisions.length === 0) missing_evidence.push("config_revisions");
  return { metrics, logs, traces, config_revisions, missing_evidence };
}

test("R2-T01: Connection-pool overflow", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "upstream_reset_before_response_started: connection pool exhausted" }],
    traces: [{ id: "t-1", status_code: "ERROR", attributes: { pool: "exhausted" } }],
    config_revisions: [{ id: "c-1", object_kind: "DestinationRule", object_name: "payments", field: "max_connections", previous_value: "100", current_value: "5", commit_sha: "abc123", committed_at: "2026-12-04T11:50:00Z", message: "reduce pool" }],
  });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, FAILURE_MECHANISMS.POOL_OVERFLOW);
});

test("R2-T02: Host ejection (not pool overflow)", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "outlier_detection: host ejected from upstream cluster" }],
  });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, FAILURE_MECHANISMS.HOST_EJECTION);
});

test("R2-T03: Deadline exceeded", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "upstream request timeout: context deadline exceeded" }],
  });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, FAILURE_MECHANISMS.DEADLINE_EXCEEDED);
});

test("R2-T04: Genuine upstream error", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "Unhandled TypeError exception in payment handler" }],
  });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, FAILURE_MECHANISMS.UPSTREAM_APP_ERROR);
});

test("R2-T05: Mesh rate limiting", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "HTTP 429 x-envoy-ratelimited local_rate_limit" }],
  });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, FAILURE_MECHANISMS.MESH_RATE_LIMIT);
});

test("R2-T06: Missing metrics -> reject unsupported attribution", () => {
  const ev = makeEvidence({ metrics: [], logs: [{ id: "l-1", message: "connection pool exhausted" }], traces: [{ id: "t-1", attributes: {} }], config_revisions: [{ id: "c-1" }] });
  const mech = classifyFailureMechanism(ev);
  const val = validateAttribution({ decision: "ATTRIBUTED", failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW, supporting_evidence_ids: ["l-1"] }, ev, mech, []);
  assert.equal(val.status, "NEEDS_REVIEW");
});

test("R2-T07: Missing logs -> reject unsupported attribution", () => {
  const ev = makeEvidence({ logs: [], traces: [{ id: "t-1", attributes: { pool: "1" } }], config_revisions: [{ id: "c-1" }] });
  const mech = classifyFailureMechanism(ev);
  const val = validateAttribution({ decision: "ATTRIBUTED", failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW, supporting_evidence_ids: ["t-1"] }, ev, mech, []);
  assert.equal(val.status, "NEEDS_REVIEW");
});

test("R2-T08: Missing traces -> reject unsupported attribution", () => {
  const ev = makeEvidence({ logs: [{ id: "l-1", message: "connection pool exhausted" }], traces: [], config_revisions: [{ id: "c-1" }] });
  const mech = classifyFailureMechanism(ev);
  const val = validateAttribution({ decision: "ATTRIBUTED", failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW, supporting_evidence_ids: ["l-1"] }, ev, mech, []);
  assert.equal(val.status, "NEEDS_REVIEW");
});

test("R2-T09: Invalid evidence IDs -> reject Gemini response", () => {
  const ev = makeEvidence({ logs: [{ id: "l-1", message: "connection pool exhausted" }], traces: [{ id: "t-1", attributes: {} }], config_revisions: [{ id: "c-1" }] });
  const mech = classifyFailureMechanism(ev);
  const val = validateAttribution({ decision: "ATTRIBUTED", failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW, supporting_evidence_ids: ["fake-id-999"] }, ev, mech, []);
  assert.equal(val.status, "NEEDS_REVIEW");
});

test("R2-T10: Incorrect configuration values -> reject", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "connection pool exhausted" }],
    traces: [{ id: "t-1", attributes: {} }],
    config_revisions: [{ id: "c-1", object_kind: "DestinationRule", object_name: "payments", field: "max_connections", previous_value: "100", current_value: "5", commit_sha: "abc", committed_at: "2026-12-04T11:50:00Z" }],
  });
  const mech = classifyFailureMechanism(ev);
  const val = validateAttribution({
    decision: "ATTRIBUTED",
    failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW,
    supporting_evidence_ids: ["l-1"],
    candidate_change: { object_kind: "DestinationRule", object_name: "payments", field: "max_connections", previous_value: "999", current_value: "5", commit_sha: "abc" },
  }, ev, mech, []);
  assert.equal(val.status, "NEEDS_REVIEW");
});

test("R2-T11 & R2-T12: Multiple candidate changes & recent unrelated commit excluded", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "connection pool exhausted" }],
    config_revisions: [
      { id: "c-unrelated", object_kind: "ConfigMap", object_name: "ui-banner", field: "text", committed_at: "2026-12-04T11:59:00Z", message: "typo fix" },
      { id: "c-pool", object_kind: "DestinationRule", object_name: "payments", field: "max_connections", committed_at: "2026-12-04T11:45:00Z", message: "lower pool" },
    ],
  });
  const mech = classifyFailureMechanism(ev);
  const candidates = analyzeConfigCandidates(ev, mech, baseIncident);
  assert.equal(candidates[0].id, "c-pool");
  assert.equal(candidates[0].selected, true);
  assert.equal(candidates[1].selected, false);
});

test("R2-T13: Insufficient evidence -> NEEDS_REVIEW", () => {
  const ev = makeEvidence({ logs: [], traces: [], config_revisions: [] });
  const mech = classifyFailureMechanism(ev);
  assert.equal(mech.mechanism, null);
  assert.equal(mech.ambiguous, true);
});

test("R2-T14: Malformed Gemini JSON -> reject safely", async () => {
  const res = await analyzeWithGemini({}, {
    apiKey: "test-key",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "{not-valid-json" }] } }] }),
    }),
  });
  assert.equal(res.ok, false);
});

test("R2-T15: Gemini unavailable -> preserve evidence and report AI failure", async () => {
  const res = await analyzeWithGemini({}, {
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /503/);
});

test("R2-T16: Validated ATTRIBUTED passes when all evidence and config match", () => {
  const ev = makeEvidence({
    logs: [{ id: "l-1", message: "connection pool exhausted" }],
    traces: [{ id: "t-1", attributes: { pool: "exhausted" } }],
    config_revisions: [{ id: "c-1", object_kind: "DestinationRule", object_name: "payments", field: "max_connections", previous_value: "100", current_value: "5", commit_sha: "abc", committed_at: "2026-12-04T11:50:00Z", message: "pool" }],
  });
  const mech = classifyFailureMechanism(ev);
  const candidates = analyzeConfigCandidates(ev, mech, baseIncident);
  const val = validateAttribution({
    decision: "ATTRIBUTED",
    failure_mechanism: FAILURE_MECHANISMS.POOL_OVERFLOW,
    supporting_evidence_ids: ["l-1", "t-1"],
    candidate_change: { object_kind: "DestinationRule", object_name: "payments", field: "max_connections", previous_value: "100", current_value: "5", commit_sha: "abc" },
  }, ev, mech, candidates);
  assert.equal(val.status, "ATTRIBUTED");
  assert.equal(val.valid, true);
});
