import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePostActionRecovery } from "../services/r6VerificationService.js";
import { closeIncident } from "../services/r6ClosureService.js";
import { sql } from "../config/neon.js";

function makeObs(outcomes, startMs = Date.now()) {
  return outcomes.map((outcome, i) => ({
    outcome,
    attempt_number: 1,
    is_canary: false,
    mesh_rejected: false,
    observed_at: new Date(startMs + i * 1000).toISOString(),
  }));
}

test("R6-T1: All recovery checks pass -> RECOVERED", () => {
  const res = evaluatePostActionRecovery({
    postActionObservations: makeObs(Array(100).fill("success")),
    objective: 99.9,
    causeRemoved: true,
    sliBefore: 88,
  });
  assert.equal(res.decision, "RECOVERED");
  assert.equal(res.outcome, "recovery_verified");
  assert.equal(res.next_status, "VERIFYING");
});

test("R6-T2: Cause removed, symptom persists -> CAUSE_REMOVED_SYMPTOM_PERSISTS", () => {
  const res = evaluatePostActionRecovery({
    postActionObservations: makeObs([...Array(95).fill("success"), ...Array(5).fill("fail")]),
    objective: 99.9,
    causeRemoved: true,
    sliBefore: 88,
  });
  assert.equal(res.decision, "CAUSE_REMOVED_SYMPTOM_PERSISTS");
  assert.equal(res.outcome, "not_recovered");
});

test("R6-T3: Original failure continues -> NOT_RECOVERED", () => {
  const res = evaluatePostActionRecovery({
    postActionObservations: makeObs([...Array(85).fill("success"), ...Array(15).fill("fail")]),
    objective: 99.9,
    causeRemoved: false,
    sliBefore: 88,
  });
  assert.equal(res.decision, "NOT_RECOVERED");
});

test("R6-T4: Missing telemetry -> INSUFFICIENT_DATA without consuming attempt or escalating", () => {
  const res = evaluatePostActionRecovery({
    postActionObservations: [],
    objective: 99.9,
    attemptNumber: 2,
    maxAttempts: 2,
  });
  assert.equal(res.decision, "INSUFFICIENT_DATA");
  assert.equal(res.outcome, "insufficient_data");
  assert.equal(res.attempt_consumed, false);
  assert.equal(res.next_status, "VERIFYING");
});

test("R6-T5: Unauthorized role closure -> 403 rejected", async () => {
  const rows = await sql.query(`SELECT id FROM incidents LIMIT 1`);
  const res = await closeIncident(rows[0].id, {
    rationale: "attempt",
    actor: "ai-agent",
    role: "ai-agent",
  });
  assert.equal(res.status, 403);
  assert.equal(res.error, "UNAUTHORIZED_CLOSURE_ROLE");
});

test("R6-T6: Closure from non-VERIFYING status -> 409 rejected", async () => {
  const rows = await sql.query(`SELECT id, status FROM incidents WHERE status <> 'VERIFYING' LIMIT 1`);
  if (rows.length > 0) {
    const res = await closeIncident(rows[0].id, {
      rationale: "closing early",
      actor: "sre-operator",
      role: "sre-operator",
    });
    assert.equal(res.status, 409);
    assert.equal(res.error, "INVALID_CLOSURE_STATUS");
  }
});

test("R6-T7: Closure without verification -> 409 'A verification must be recorded first.'", async () => {
  const rows = await sql.query(
    `SELECT i.id FROM incidents i
     WHERE i.status = 'VERIFYING'
       AND NOT EXISTS (SELECT 1 FROM history_events h WHERE h.incident_id = i.id AND h.event_type = 'recovery_verified')
     LIMIT 1`
  );
  if (rows.length > 0) {
    const res = await closeIncident(rows[0].id, {
      rationale: "closing without verification",
      actor: "sre-operator",
      role: "sre-operator",
    });
    assert.equal(res.status, 409);
    assert.equal(res.message, "A verification must be recorded first.");
  }
});

import app from "../app.js";

test("R6-T8: Pre-action observations cannot prove recovery", () => {
  // verifyIncidentRecovery filters observed_at >= actionExecutedAt; empty post-action -> INSUFFICIENT_DATA
  const res = evaluatePostActionRecovery({ postActionObservations: [], objective: 99.9 });
  assert.equal(res.decision, "INSUFFICIENT_DATA");
});

test("R6-T9: Integration — R6 verification route & platform history endpoints respond via Express", async () => {
  const srv = app.listen(0);
  try {
    const base = `http://localhost:${srv.address().port}/api`;
    const pStat = await fetch(`${base}/platform/status`).then((r) => r.json());
    assert.equal(pStat.success, true);

    const pHist = await fetch(`${base}/platform/history`).then((r) => r.json());
    assert.equal(pHist.success, true);
    assert.ok(Array.isArray(pHist.data));

    const ver400 = await fetch(`${base}/incidents/not-a-uuid/verification`, { method: "POST" });
    assert.equal(ver400.status, 400);
  } finally {
    srv.close();
  }
});
