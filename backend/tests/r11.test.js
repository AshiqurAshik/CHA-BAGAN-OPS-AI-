import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";
import {
  evaluateSafetyChain,
  predictSilentRegression,
  resolveRevertConflicts,
  validateR11GeminiOutput,
} from "../services/r11GitSagaService.js";

const DEMO_INCIDENT_ID = "67ec69d9-daef-4e51-bb93-052537b389ed"; // INC-043 (DEMO)

test("R11 Unit: 9-guard safety chain, field-level revert conflicts, silent regression & Gemini guards", () => {
  // 1. Kill switch & autonomy < L1
  const ks = evaluateSafetyChain({ config: { kill_switch: true }, autonomyLevel: "L1" });
  assert.equal(ks.refused.guard, "kill_switch");
  const l0 = evaluateSafetyChain({ config: { kill_switch: false }, autonomyLevel: "L0" });
  assert.equal(l0.refused.guard, "kill_switch");

  // 2. Attribution not ATTRIBUTED/CONFIRMED -> NEEDS_REVIEW
  const attrFail = evaluateSafetyChain({
    config: { kill_switch: false },
    r10Investigation: { outcome: "INSUFFICIENT_EVIDENCE" },
    r10EvidenceIds: ["e1"],
  });
  assert.equal(attrFail.needsReview.guard, "attribution");

  // 3 & 4. Human recency <= 30m + Emergency pattern -> WARN (propose & wait)
  const now = new Date("2026-12-04T20:00:00.000Z");
  const recWarn = evaluateSafetyChain({
    config: { kill_switch: false, human_recency_minutes: 30, emergency_pattern: "^EMERGENCY-" },
    r10Investigation: { outcome: "CONFIRMED" },
    r10EvidenceIds: ["e1"],
    targetRevision: {
      author: "alice",
      committed_at: "2026-12-04T19:45:00.000Z",
      message: "EMERGENCY-99: tighten pool",
      change_record_id: "CHG-99",
    },
    now,
  });
  assert.equal(recWarn.refused, null);
  assert.equal(recWarn.chain.find((g) => g.guard === "human_recency").result, "WARN");
  assert.equal(recWarn.chain.find((g) => g.guard === "emergency").result, "WARN");

  // 5. Self-heal out-of-band refusal
  const oob = evaluateSafetyChain({
    config: { kill_switch: false },
    r10Investigation: { outcome: "CONFIRMED" },
    r10EvidenceIds: ["e1"],
    outOfBandClusterEditRequested: true,
    controller: { type: "argocd", self_heal: true },
  });
  assert.equal(oob.refused.guard, "self_heal");

  // 8. Blast radius refusal
  const br = evaluateSafetyChain({
    config: { kill_switch: false },
    r10Investigation: { outcome: "CONFIRMED" },
    r10EvidenceIds: ["e1"],
    proposedDiffTouchesOtherObjects: true,
  });
  assert.equal(br.refused.guard, "blast_radius");

  // Revert conflict resolution: unrelated field -> field_level; same field -> needs_review
  const targetRev = { field: "maxConnections", previous_value: "100", current_value: "10", commit_sha: "c1" };
  const fieldLevel = resolveRevertConflicts(targetRev, [{ commit_sha: "c2", author: "bob", field: "connectTimeout" }]);
  assert.equal(fieldLevel.conflict_resolution, "field_level");
  const sameField = resolveRevertConflicts(targetRev, [{ commit_sha: "c3", author: "bob", field: "maxConnections" }]);
  assert.equal(sameField.conflict_resolution, "needs_review");

  // Flux silent regression prediction
  const fluxPred = predictSilentRegression({ type: "flux", self_heal: true, sync_interval_minutes: 10 });
  assert.equal(fluxPred.predicted, true);
  assert.ok(fluxPred.watch_signals.includes("upstream_cx_overflow"));

  // Gemini R11 guard: reject missing compensation & unknown evidence ID
  const badComp = validateR11GeminiOutput(
    { confidence: "HIGH", steps: [{ step: "OPEN_PR", compensation: "", evidence_ids: [] }] },
    new Set(["e1"])
  );
  assert.equal(badComp.valid, false);
  const badEv = validateR11GeminiOutput(
    { confidence: "HIGH", steps: [{ step: "PRECHECK", compensation: "none", evidence_ids: ["fake-id"] }] },
    new Set(["e1"])
  );
  assert.equal(badEv.valid, false);
});

test("R11 Integration: Plan L1 Git Saga, idempotency replay, approval/CI/merge gates, sync handoff & reverse compensation", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;
  const idemKey = `r11-test-${Date.now()}`;

  try {
    // 1. Plan saga
    const planRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "DEMO",
        idempotency_key: idemKey,
        useGemini: false,
        controller: { type: "flux", self_heal: true, sync_interval_minutes: 10 },
      }),
    });
    assert.equal(planRes.status, 200);
    const saga = (await planRes.json()).data;
    assert.equal(saga.saga_status, "AWAITING_APPROVAL");
    assert.equal(saga.replayed, false);
    assert.equal(saga.steps.length, 8);

    // 2. Idempotency replay
    const replayRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "DEMO", idempotency_key: idemKey, useGemini: false }),
    });
    const replayed = (await replayRes.json()).data;
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.id, saga.id);

    // 3. Merge blocked without approval
    const blockedMerge = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga/${saga.id}/advance`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step: "MERGE" }),
    });
    assert.equal(blockedMerge.status, 409);

    // 4. Approve -> CI_PASS -> MERGE -> SYNC_CONFIRMED -> VERIFY_HANDOFF
    const appRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga/${saga.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        approver: "ashik-sre",
        approver_role: "sre-oncall-lead",
        approved_commit: saga.proposed_change.base_commit,
        rationale: "Approved field-level pool revert",
      }),
    });
    assert.equal(appRes.status, 200);

    for (const body of [
      { step: "CI_PASS", ci_status: "PASS" },
      { step: "MERGE", merge_commit: saga.proposed_change.base_commit },
      { step: "SYNC_CONFIRMED", live_value: saga.proposed_change.fields?.[0]?.to_value },
      { step: "VERIFY_HANDOFF" },
    ]) {
      const adv = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga/${saga.id}/advance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(adv.status, 200);
    }

    const getFinal = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga?scenarioId=DEMO`);
    const finalData = (await getFinal.json()).data;
    assert.equal(finalData.latest_saga.saga_status, "COMPLETED_PENDING_VERIFY");
    assert.equal(finalData.latest_saga.recovery_verified, false);

    // 5. Reverse compensation test on a fresh saga
    const compPlanRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "DEMO", idempotency_key: `${idemKey}-comp`, useGemini: false }),
    });
    const compSaga = (await compPlanRes.json()).data;
    const compRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/git-saga/${compSaga.id}/compensate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ failed_step: "CI_PASS", reason: "CI failed; rolling back branch & PR" }),
    });
    assert.equal(compRes.status, 200);
    const compData = (await compRes.json()).data;
    assert.equal(compData.saga_status, "COMPENSATED");
    assert.ok(compData.compensation_log.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
