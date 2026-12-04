import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePostActionRecovery } from "../services/r6VerificationService.js";

function makePostObs(outcomes, startMs = Date.now()) {
  return outcomes.map((outcome, i) => ({
    outcome,
    attempt_number: 1,
    is_canary: false,
    mesh_rejected: false,
    observed_at: new Date(startMs + i * 1000).toISOString(),
  }));
}

test("R6-Step1-T1: Successful recovery -> recovery_verified, stays VERIFYING (never RESOLVED)", () => {
  const obs = makePostObs(Array(100).fill("success"));
  const res = evaluatePostActionRecovery({
    postActionObservations: obs,
    objective: 99.9,
    causeRemoved: true,
  });
  assert.equal(res.outcome, "recovery_verified");
  assert.equal(res.cause_removed, true);
  assert.equal(res.symptom_resolved, true);
  assert.equal(res.next_status, "VERIFYING");
});

test("R6-Step1-T2: Failed recovery with attempts remaining -> PLANNING", () => {
  const obs = makePostObs([...Array(90).fill("success"), ...Array(10).fill("fail")]);
  const res = evaluatePostActionRecovery({
    postActionObservations: obs,
    objective: 99.9,
    causeRemoved: true,
    attemptNumber: 1,
    maxAttempts: 2,
  });
  assert.equal(res.outcome, "not_recovered");
  assert.equal(res.cause_removed, true);
  assert.equal(res.symptom_resolved, false);
  assert.equal(res.next_status, "PLANNING");
});

test("R6-Step1-T3: Bouncing recovery -> fails verification", () => {
  // First 999 success, last 10 fail -> overall 99.0% (< 99.9%) and tail fails
  const obs = makePostObs([...Array(50).fill("success"), ...Array(10).fill("fail")]);
  const res = evaluatePostActionRecovery({
    postActionObservations: obs,
    objective: 99.9,
    causeRemoved: true,
  });
  assert.equal(res.outcome, "not_recovered");
  assert.equal(res.symptom_resolved, false);
});

test("R6-Step1-T4: Max verification attempts exceeded -> ESCALATED", () => {
  const obs = makePostObs([...Array(90).fill("success"), ...Array(10).fill("fail")]);
  const res = evaluatePostActionRecovery({
    postActionObservations: obs,
    objective: 99.9,
    attemptNumber: 2,
    maxAttempts: 2,
  });
  assert.equal(res.next_status, "ESCALATED");
});
