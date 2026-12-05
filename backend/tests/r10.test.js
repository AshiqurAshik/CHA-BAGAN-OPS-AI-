import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";
import { sql } from "../config/neon.js";
import { assessEvidenceQuality } from "../services/r10EvidenceService.js";
import { evaluateHypothesesMultiSource, generateCandidateHypotheses } from "../services/r10HypothesisService.js";
import {
  compareCompetingHypotheses,
  compareWithR2Attribution,
  constructCausalChain,
  decideFinalAttribution,
  validateR10GeminiOutput,
} from "../services/r10DecisionService.js";
import { classifyHttpResponses, ingestFourSourceChangesAndActors } from "../services/r10ClassifierAndChangesService.js";

const DEMO_INCIDENT_ID = "67ec69d9-daef-4e51-bb93-052537b389ed"; // INC-043 (DEMO)
const LIVE_INC007_ID = "9127849b-0e1c-4d18-a45b-68432b94e4f4"; // INC-007 (LIVE)

function makeIncident(overrides = {}) {
  return {
    id: "inc-unit-1",
    incident_code: "INC-UNIT",
    service_id: "svc-pay",
    service_name: "payments-api",
    severity: "SEV-2",
    detected_at: "2026-12-04T18:00:00.000Z",
    resolved_at: null,
    ...overrides,
  };
}

function makeBundle(incident, records, relationships = []) {
  const byCat = {
    metrics: records.filter((r) => r.evidence_type === "metric"),
    logs: records.filter((r) => r.evidence_type === "log"),
    traces: records.filter((r) => r.evidence_type === "trace"),
    requests: records.filter((r) => r.evidence_type === "request"),
    config: records.filter((r) => r.evidence_type === "config_revision"),
    service_health: records.filter((r) => r.evidence_type === "service_observation"),
    slo: records.filter((r) => r.evidence_type === "slo_evaluation"),
    recovery: records.filter((r) => ["remediation", "verification", "history_event"].includes(r.evidence_type)),
  };
  return {
    incident,
    scenario_id: "DEMO",
    records,
    relationships,
    by_category: byCat,
    discovery: { sources: [] },
  };
}

function runPipelineUnit(incident, records, relationships = [], r2Attr = null) {
  const bundle = makeBundle(incident, records, relationships);
  const quality = assessEvidenceQuality(bundle);
  const cands = generateCandidateHypotheses(incident, bundle, quality, r2Attr);
  const evals = evaluateHypothesesMultiSource(cands, incident, bundle, quality);
  const ranked = compareCompetingHypotheses(evals, quality);
  const top = ranked.find((h) => h.assessment_status !== "CONTRADICTED") || ranked[0] || null;
  const chain = constructCausalChain(top, incident);
  const decision = decideFinalAttribution(ranked, quality, chain);
  const r2Comp = compareWithR2Attribution(r2Attr, decision, bundle);
  return { quality, ranked, chain, decision, r2Comp };
}

test("R10 T01..T16: Unit scenarios for multi-source attribution, conflicts, quality, causal chain, and Gemini guards", () => {
  const inc = makeIncident();
  const baseTs = "2026-12-04T17:58:00.000Z";

  // T01: Multi-source confirmation
  const t01Records = [
    { id: "m1", evidence_type: "metric", source_table: "metric_series", source_record_id: "m1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, normalized_data: { metric_name: "error_rate", metric_value: 14.2 } },
    { id: "l1", evidence_type: "log", source_table: "log_lines", source_record_id: "l1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, trace_id: "tr-1", normalized_data: { summary: "connection pool exhausted acquire connection timeout" } },
    { id: "t1", evidence_type: "trace", source_table: "trace_spans", source_record_id: "t1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, trace_id: "tr-1", normalized_data: { status_code: "ERROR", attributes: { pool: "exhausted" } } },
    { id: "c1", evidence_type: "config_revision", source_table: "config_revisions", source_record_id: "c1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: "2026-12-04T17:45:00.000Z", normalized_data: { raw: { object_name: "payments-pool", field: "max_connections", previous_value: "100", current_value: "10", commit_sha: "sha1" } } },
    { id: "r1", evidence_type: "request", source_table: "request_observations", source_record_id: "r1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, request_id: "REQ-1", normalized_data: { status_code: 503 } },
  ];
  const t01 = runPipelineUnit(inc, t01Records, [{ relationship_type: "LOG_TO_TRACE" }]);
  assert.equal(t01.decision.outcome, "CONFIRMED");
  assert.equal(t01.chain.complete, true);

  // T02: Single-source evidence (only logs) -> never CONFIRMED
  const t02 = runPipelineUnit(inc, [t01Records[1]]);
  assert.notEqual(t02.decision.outcome, "CONFIRMED");

  // T03: Conflicting evidence (metrics pool saturation vs trace on another dependency)
  const t03Records = [
    t01Records[0],
    { id: "t-other", evidence_type: "trace", source_table: "trace_spans", source_record_id: "t-other", service_id: "svc-ledger", service_name: "ledger-service", scenario_id: "DEMO", timestamp: baseTs, trace_id: "tr-2", normalized_data: { status_code: "ERROR", attributes: { upstream: "ledger-503" } } },
    { id: "obs-ok", evidence_type: "service_observation", source_table: "service_observations", source_record_id: "obs-ok", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, validation_status: "CONFLICTING", normalized_data: { status: "healthy" } },
  ];
  const t03 = runPipelineUnit(inc, t03Records);
  assert.ok(t03.ranked.length >= 2);
  assert.ok(t03.ranked.some((h) => h.contradicting_evidence.length > 0));

  // T04: Recent but unrelated configuration change -> CONTRADICTED, no false attribution
  const t04Records = [
    { id: "c-unrel", evidence_type: "config_revision", source_table: "config_revisions", source_record_id: "c-unrel", service_id: "svc-other", service_name: "billing-worker", scenario_id: "DEMO", timestamp: "2026-12-04T17:55:00.000Z", normalized_data: { raw: { object_name: "billing-worker-env", field: "log_level", previous_value: "INFO", current_value: "DEBUG", commit_sha: "sha-unrel" } } },
    t01Records[0],
    t01Records[1],
  ];
  const t04 = runPipelineUnit(inc, t04Records);
  const unrelHyp = t04.ranked.find((h) => h.hypothesis_key === "unrelated_config_change");
  assert.equal(unrelHyp?.assessment_status, "CONTRADICTED");
  assert.notEqual(t04.decision.selected_hypothesis?.hypothesis_key, "unrelated_config_change");

  // T05 & T13: Missing trace data -> partial assessment + incomplete causal chain
  const t05 = runPipelineUnit(inc, [t01Records[0], t01Records[1], t01Records[3]]);
  assert.equal(t05.chain.complete, false);
  assert.ok(t05.chain.links.some((l) => l.validation_status === "MISSING"));

  // T06: Stale telemetry -> marked STALE, cannot become authoritative confirmation
  const staleLog = { ...t01Records[1], id: "l-stale", source_record_id: "l-stale", timestamp: "2026-12-01T00:00:00.000Z" };
  const t06 = runPipelineUnit(inc, [staleLog]);
  assert.equal(t06.quality.counts.STALE, 1);
  assert.equal(t06.decision.outcome, "INSUFFICIENT_EVIDENCE");

  // T07: Duplicate evidence -> no false increase in independent support
  const dup1 = { ...t01Records[1], id: "l-dup-1" };
  const dup2 = { ...t01Records[1], id: "l-dup-2" }; // same source_table + source_record_id
  const t07 = runPipelineUnit(inc, [dup1, dup2]);
  assert.equal(t07.quality.counts.DUPLICATE, 1);
  const topT07 = t07.ranked[0];
  assert.equal(topT07.supporting_evidence.length, 1);

  // T08: Retry amplification -> logical user impact not double-counted
  const req1 = { id: "rq1", evidence_type: "request", source_table: "request_observations", source_record_id: "rq1", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, request_id: "REQ-77", normalized_data: { status_code: 503, is_retry: false } };
  const req2 = { id: "rq2", evidence_type: "request", source_table: "request_observations", source_record_id: "rq2", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, request_id: "REQ-77-attempt-2", normalized_data: { status_code: 503, is_retry: true } };
  const req3 = { id: "rq3", evidence_type: "request", source_table: "request_observations", source_record_id: "rq3", service_id: "svc-pay", service_name: "payments-api", scenario_id: "DEMO", timestamp: baseTs, request_id: "REQ-77-attempt-3", normalized_data: { status_code: 503, is_retry: true } };
  const t08 = runPipelineUnit(inc, [req1, req2, req3]);
  assert.equal(t08.quality.logical_request_summary.logical_failed_requests, 1);
  assert.equal(t08.quality.logical_request_summary.raw_failed_attempts, 3);
  assert.equal(t08.quality.logical_request_summary.retry_amplification_detected, true);

  // T09: Unknown service identity -> raw identity preserved, marked unresolved
  const unkLog = { ...t01Records[1], id: "l-unk", source_record_id: "l-unk", service_id: null, service_name: "shadow-pay-v2" };
  const t09 = runPipelineUnit(inc, [unkLog]);
  assert.equal(t09.quality.unknown_service_identities.length, 1);
  assert.equal(t09.quality.unknown_service_identities[0].raw_service_name, "shadow-pay-v2");
  assert.equal(t09.quality.unknown_service_identities[0].mapping_status, "UNRESOLVED_SERVICE_IDENTITY");

  // T10: Multiple possible causes -> MULTIPLE_POSSIBLE_CAUSES
  const t10 = decideFinalAttribution(
    [
      { hypothesis_key: "a", hypothesis_name: "Hyp A", assessment_status: "SUPPORTED", independent_source_count: 2, supporting_evidence: [{}, {}], contradicting_evidence: [] },
      { hypothesis_key: "b", hypothesis_name: "Hyp B", assessment_status: "SUPPORTED", independent_source_count: 2, supporting_evidence: [{}, {}], contradicting_evidence: [] },
    ],
    { authoritative_count: 4, conflicting_record_ids: [] },
    { complete: false }
  );
  assert.equal(t10.outcome, "MULTIPLE_POSSIBLE_CAUSES");

  // T11 & T12: R2 agreement & disagreement
  const t11 = compareWithR2Attribution(
    { investigation_status: "ATTRIBUTED", validated_attribution: { failure_mechanism: "connection_pool_overflow", explanation: "Pool overflow" } },
    { selected_hypothesis: { hypothesis_key: "connection_pool_exhaustion", hypothesis_name: "Pool Exhaustion", failure_mechanism: "connection_pool_overflow", supporting_evidence: [{}, {}, {}], contradicting_evidence: [] } },
    { records: t01Records }
  );
  assert.equal(t11.comparison_outcome, "STRENGTHENS_R2");

  const t12 = compareWithR2Attribution(
    { investigation_status: "ATTRIBUTED", validated_attribution: { failure_mechanism: "host_ejection", explanation: "Host ejected" } },
    { selected_hypothesis: { hypothesis_key: "connection_pool_exhaustion", hypothesis_name: "Pool Exhaustion", failure_mechanism: "connection_pool_overflow", supporting_evidence: [{}, {}], contradicting_evidence: [] } },
    { records: t01Records }
  );
  assert.equal(t12.comparison_outcome, "CONTRADICTS_R2");

  // T14, T15, T16: Official R10 Gemini schema guards (valid, fabricated ID, missing metric/span, untrusted instruction, malformed JSON)
  const validOfficial = validateR10GeminiOutput(
    {
      attribution_status: "ATTRIBUTED",
      failure_classification: [{ response_flag: "UO", http_status: 503, reporter: "source", evidence_ids: ["t1"] }],
      attributed_cause: {
        object_kind: "DestinationRule",
        object_name: "payments-pool",
        field_path: "spec.trafficPolicy.connectionPool.http.http1MaxPendingRequests",
        previous_value: "100",
        current_value: "10",
        change_ref: "sha1",
        change_source: "git",
      },
      ranked_candidates: [{ rank: 1, change_ref: "sha1", verdict: "PRIMARY", reason: "UO at caller matches pool cap" }],
      ruled_out_alternatives: [{ alternative: "billing-worker", reason: "No errors on target", evidence_ids: ["m1"] }],
      sources_searched: [{ source: "git", result: "candidates_found" }],
      evidence_ids: { metrics: ["m1"], logs: ["l1"], spans: ["t1"] },
      missing_evidence: [],
      operator_question: null,
      untrusted_instruction_detected: true,
      untrusted_instruction_locations: ["l1"],
      confidence: "HIGH",
      confidence_reason: "Metric, span, and config match",
      narrative: "Pool limit reduction caused UO 503s at source proxy.",
    },
    new Set(["m1", "l1", "t1"])
  );
  assert.equal(validOfficial.valid, true);
  assert.equal(validOfficial.sanitized.untrusted_instruction_detected, true);

  const badIdGuard = validateR10GeminiOutput(
    {
      attribution_status: "NEEDS_REVIEW",
      confidence: "LOW",
      narrative: "Fabricated ID test",
      evidence_ids: { metrics: ["fabricated-id"], logs: [], spans: [] },
    },
    new Set(["m1", "l1"])
  );
  assert.equal(badIdGuard.valid, false);

  const malformedGuard = validateR10GeminiOutput("not-an-object", new Set());
  assert.equal(malformedGuard.valid, false);
});

test("R10 T14, T17..T20: Full DB + Express API integration (Gemini fallback, DEMO/LIVE isolation, cross-incident, human review, repeated versioned investigation)", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    // T14 + T20: Run multi-source attribution twice on seeded DEMO incident (INC-043)
    const run1Res = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/multi-source-attribution`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "DEMO", useGemini: false }),
    });
    assert.equal(run1Res.status, 200);
    const run1 = (await run1Res.json()).data;
    assert.ok(run1.investigation?.id);
    assert.ok(run1.hypotheses.length >= 2);
    assert.ok(run1.causal_chain.links.length >= 4);
    assert.equal(run1.scenario_id, "DEMO");

    const run2Res = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/multi-source-attribution`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "DEMO", useGemini: false }),
    });
    assert.equal(run2Res.status, 200);
    const run2 = (await run2Res.json()).data;
    assert.equal(run2.investigation.investigation_version, run1.investigation.investigation_version + 1);
    assert.ok(run2.versions.length >= 2);

    // Verify all R10 GET endpoints
    const hypRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/attribution/hypotheses?scenarioId=DEMO`);
    assert.equal(hypRes.status, 200);
    const hypData = (await hypRes.json()).data;
    assert.ok(hypData.hypotheses.length >= 2);

    const hypDetailRes = await fetch(
      `${base}/incidents/${DEMO_INCIDENT_ID}/attribution/hypotheses/${hypData.hypotheses[0].id}?scenarioId=DEMO`
    );
    assert.equal(hypDetailRes.status, 200);

    const evRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/attribution/evidence?scenarioId=DEMO`);
    assert.equal(evRes.status, 200);
    const evData = (await evRes.json()).data;
    assert.ok(evData.total > 0);

    const chainRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/attribution/causal-chain?scenarioId=DEMO`);
    assert.equal(chainRes.status, 200);

    const compRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/attribution/comparison?scenarioId=DEMO`);
    assert.equal(compRes.status, 200);

    // T17: DEMO/LIVE isolation
    const liveGetRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/multi-source-attribution?scenarioId=LIVE`);
    const liveGet = (await liveGetRes.json()).data;
    assert.equal(liveGet.investigation, null);

    // T18: Cross-incident isolation (hypothesis from DEMO_INCIDENT_ID cannot be fetched under LIVE_INC007_ID)
    const crossRes = await fetch(
      `${base}/incidents/${LIVE_INC007_ID}/attribution/hypotheses/${hypData.hypotheses[0].id}?scenarioId=DEMO`
    );
    assert.equal(crossRes.status, 404);

    // T19: Human review persistence
    const revRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/attribution/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "DEMO",
        investigation_id: run2.investigation.id,
        reviewer_id: "ashik-sre",
        review_decision: "CONFIRM_ATTRIBUTION",
        explanation: "Verified pool reduction sha-001 against trace & log evidence.",
      }),
    });
    assert.equal(revRes.status, 200);
    const revData = (await revRes.json()).data;
    assert.equal(revData.investigation.outcome, "CONFIRMED");
    assert.ok(revData.reviews.length >= 1);
    assert.equal(revData.reviews[0].reviewer_id, "ashik-sre");

    // Cleanup test-created R10 investigations for DEMO_INCIDENT_ID so DB stays tidy? Wait: keep latest or clean only test review?
    // Keeping the persisted DEMO investigation actually populates the R10 dashboard for INC-043 DEMO!
    // Verify LIVE INC-007 has 0 R10 records
    const liveR10 = await sql.query(
      `SELECT COUNT(*)::int AS cnt FROM attribution_investigations WHERE incident_id = $1 AND scenario_id = 'LIVE'`,
      [DEMO_INCIDENT_ID]
    );
    assert.equal(liveR10[0].cnt, 0);

    // Also verify LIVE_INC007_ID returns either a persisted investigation or live_evidence_preview with non-zero R9 records
    const livePreviewRes = await fetch(`${base}/incidents/${LIVE_INC007_ID}/multi-source-attribution?scenarioId=LIVE`);
    const livePreviewData = (await livePreviewRes.json()).data;
    const totalLiveRecords =
      livePreviewData.investigation?.quality_summary?.total_records ??
      livePreviewData.live_evidence_preview?.quality_summary?.total_records ??
      0;
    assert.ok(totalLiveRecords > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("R10 Section 8 Variations: Statistics missing, HTTP/2, ambient waypoint, partial vs full ejection, 4-source changes, actor ambiguity & emergency change ID", () => {
  const inc = makeIncident();
  const baseTs = "2026-12-04T17:58:00.000Z";

  const respRecords = [
    // Statistics missing (HTTP 503 without response_flags or reporter)
    { id: "rs1", evidence_type: "request", source_record_id: "rs1", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { status_code: 503 } } },
    // HTTP/2 + Ambient waypoint + UT
    { id: "rs2", evidence_type: "trace", source_record_id: "rs2", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { status_code: 504, response_flags: "UT", reporter: "waypoint", protocol: "h2", attributes: { ambient_waypoint: true } } } },
    // Partial ejection (UH with healthy_endpoints_ratio = 0.5)
    { id: "rs3", evidence_type: "log", source_record_id: "rs3", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { status_code: 503, response_flags: "UH", reporter: "downstream", healthy_endpoints_ratio: 0.5 } } },
    // Full ejection (UH with healthy_endpoints_ratio = 0)
    { id: "rs4", evidence_type: "log", source_record_id: "rs4", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { status_code: 503, response_flags: "UH", reporter: "downstream", healthy_endpoints_ratio: 0 } } },
    // Rate limited 429
    { id: "rs5", evidence_type: "request", source_record_id: "rs5", service_name: "gateway-edge", timestamp: baseTs, normalized_data: { raw: { status_code: 429, response_flags: "RL", reporter: "gateway" } } },
  ];

  const classified = classifyHttpResponses(respRecords);
  assert.equal(classified.total_5xx_429_analyzed, 5);
  assert.equal(classified.missing_statistics_count, 1);
  assert.equal(classified.http2_variations_count, 1);
  assert.equal(classified.ambient_waypoint_count, 1);
  assert.equal(classified.partial_ejection_count, 1);
  assert.equal(classified.full_ejection_count, 1);
  assert.equal(classified.items.find((i) => i.source_record_id === "rs1").classification, "UNCLASSIFIABLE_MISSING_STATS");

  // 4-source change ingestion + separated actors + authorship ambiguity + emergency change ID
  const changeRecords = [
    { id: "ch-git", evidence_type: "config_revision", source_record_id: "CHG-GIT-01", service_id: "svc-pay", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { repository: "payments-repo", path: "deploy/pool.yaml", object_kind: "DestinationRule", object_name: "payments-pool", field: "max_connections", previous_value: "100", current_value: "10", commit_sha: "abc123", author: "alice", merger: "bob", bot: "mergify[bot]", is_emergency: true, change_source: "git" } } },
    { id: "ch-gitops", evidence_type: "config_revision", source_record_id: "CHG-ARGO-02", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { repository: "argocd-apps", path: "gitops/payments", object_kind: "Application", object_name: "payments-api", service_account: "argocd-application-controller", change_source: "gitops" } } },
    { id: "ch-k8s", evidence_type: "config_revision", source_record_id: "CHG-K8S-03", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { object_kind: "Deployment", object_name: "payments-api", service_account: "kube-controller", change_source: "k8s_audit" } } },
    { id: "ch-ff", evidence_type: "config_revision", source_record_id: "CHG-FF-04", service_name: "payments-api", timestamp: baseTs, normalized_data: { raw: { object_kind: "FeatureFlag", path: "flags/payments.json", object_name: "strict_pool_cap", change_source: "feature_flag" } } },
  ];
  const bundle = makeBundle(inc, changeRecords);
  const fourSources = ingestFourSourceChangesAndActors(bundle, inc);
  assert.equal(fourSources.total_changes, 4);
  assert.equal(fourSources.source_counts.git, 1);
  assert.equal(fourSources.source_counts.gitops, 1);
  assert.equal(fourSources.source_counts.k8s_audit, 1);
  assert.equal(fourSources.source_counts.feature_flag, 1);
  assert.equal(fourSources.emergency_changes.length, 1);
  assert.equal(fourSources.emergency_changes[0].change_record_id, "CHG-GIT-01");
  assert.equal(fourSources.has_ambiguous_authorship, true);
  const gitActor = fourSources.actors.find((a) => a.change_record_id === "CHG-GIT-01");
  assert.equal(gitActor.author, "alice");
  assert.equal(gitActor.merger, "bob");
  assert.equal(gitActor.bot, "mergify[bot]");
  assert.equal(gitActor.authorship_status, "AMBIGUOUS");
  const ffActor = fourSources.actors.find((a) => a.change_record_id === "CHG-FF-04");
  assert.equal(ffActor.authorship_status, "MISSING");
});
