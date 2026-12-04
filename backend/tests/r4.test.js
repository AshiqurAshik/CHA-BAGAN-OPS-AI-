import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSafetyGates, RECOVERY_LADDER } from "../services/r4Service.js";

test("R4-T01: Safe, reversible, idempotent action with low blast radius -> PASS", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    blast_radius_level: "LOW",
    recent_human_change: false,
    is_emergency_change: false,
    controller_owned: false,
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "PASS");
  assert.equal(res.requires_approval, false);
});

test("R4-T02: Non-idempotent action -> approval required (HOLD)", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "NON_IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    blast_radius_level: "LOW",
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "HOLD");
  assert.equal(res.requires_approval, true);
});

test("R4-T03: Irreversible action -> approval required (HOLD)", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "IRREVERSIBLE",
    blast_radius_level: "LOW",
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "HOLD");
  assert.equal(res.requires_approval, true);
});

test("R4-T04: Recent human configuration change -> action held", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    blast_radius_level: "LOW",
    recent_human_change: true,
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "HOLD");
  assert.equal(res.requires_approval, true);
});

test("R4-T05: Emergency configuration change -> BLOCKED", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    blast_radius_level: "LOW",
    is_emergency_change: true,
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "BLOCKED");
  assert.equal(res.requires_approval, true);
});

test("R4-T06: GitOps/controller-owned configuration -> HOLD", () => {
  const res = evaluateSafetyGates({
    idempotency_class: "IDEMPOTENT",
    reversibility_class: "REVERSIBLE",
    blast_radius_level: "LOW",
    controller_owned: true,
    maintenance_window_ok: true,
  });
  assert.equal(res.overall, "HOLD");
  assert.equal(res.requires_approval, true);
});

test("R4-T07 & T08: High or unknown blast radius -> no automatic progression", () => {
  const high = evaluateSafetyGates({ idempotency_class: "IDEMPOTENT", reversibility_class: "REVERSIBLE", blast_radius_level: "HIGH", maintenance_window_ok: true });
  const unk = evaluateSafetyGates({ idempotency_class: "IDEMPOTENT", reversibility_class: "REVERSIBLE", blast_radius_level: "UNKNOWN", maintenance_window_ok: true });
  assert.equal(high.requires_approval, true);
  assert.equal(unk.requires_approval, true);
});

test("R4-T09: Recovery ladder has all 7 official levels in order", () => {
  assert.deepEqual(
    RECOVERY_LADDER.map((l) => l.name),
    ["Retry with Backoff", "Refresh", "Circuit-Break", "Fall Back", "Roll Back", "Quarantine", "Escalate to Human"]
  );
});
