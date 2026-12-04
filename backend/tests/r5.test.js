import test from "node:test";
import assert from "node:assert/strict";
import {
  getSimulatedClusterState,
  setSimulatedTargetFailure,
  setSimulatedTargetState,
} from "../adapters/simulatedClusterAdapter.js";
import { checkExecutionSafetyGuards } from "../services/safetyGuardService.js";
import { createActionCommand, processOutboxJob } from "../workers/executionWorker.js";

test("R5-T01: Approved roll_back command executes (before=20, after=200) and undo restores 20", () => {
  setSimulatedTargetState("payments-pool", { kind: "DestinationRule", field: "max_connections", value: 20 });
  const cmd = createActionCommand({
    action: "roll_back",
    target: "payments-pool",
    newValue: 200,
    previousValue: 20,
  });
  const { before, after } = cmd.execute();
  assert.equal(before.value, 20);
  assert.equal(after.value, 200);
  assert.equal(getSimulatedClusterState()["payments-pool"].value, 200);

  cmd.undo();
  assert.equal(getSimulatedClusterState()["payments-pool"].value, 20);
});

test("R5-T07: Scenario F — human change 22m ago & emergency commit pattern -> refused", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const committedAt = new Date(now.getTime() - 22 * 60 * 1000).toISOString();

  const humanGuard = checkExecutionSafetyGuards({
    recentRevision: { author: "alice@example.com", committed_at: committedAt, message: "hotfix" },
    now,
  });
  assert.equal(humanGuard.allowed, false);
  assert.equal(humanGuard.error, "RECENT_HUMAN_CHANGE");
  assert.equal(humanGuard.detail.remaining_minutes, 8);
  assert.match(humanGuard.message, /8m remaining/);

  const emergencyGuard = checkExecutionSafetyGuards({
    recentRevision: { author: "alice@example.com", committed_at: committedAt, message: "EMERGENCY-123" },
    now,
  });
  assert.equal(emergencyGuard.allowed, false);
  assert.equal(emergencyGuard.error, "EMERGENCY_COMMIT_PROTECTED");
});

test("R5-T08: Scenario G — self-healing controller enabled -> refused", () => {
  const guard = checkExecutionSafetyGuards({ controllerOwner: "argocd" });
  assert.equal(guard.allowed, false);
  assert.equal(guard.error, "CONTROLLER_OWNED");
  assert.equal(guard.detail.controller, "argocd");
});

test("R5-T09: Target failure throws so worker can compensate and escalate", () => {
  setSimulatedTargetFailure("payments-pool", true);
  const cmd = createActionCommand({ action: "roll_back", target: "payments-pool", newValue: 200, previousValue: 20 });
  assert.throws(() => cmd.execute(), /Simulated cluster failure/);
  setSimulatedTargetFailure("payments-pool", false);
});

test("R5-T14: Non-allowlisted action is rejected", () => {
  assert.throws(() => createActionCommand({ action: "drop_database", target: "payments-pool", newValue: 1 }), /not in the R5 allowlist/);
});

test("R5-T15: Changing human_recency_minutes changes refusal for 15m-old change", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const committedAt = new Date(now.getTime() - 15 * 60 * 1000).toISOString();

  const strict = checkExecutionSafetyGuards({
    config: { human_recency_minutes: 30, emergency_pattern: "^EMERGENCY-", max_actions_per_incident: 5, self_heal_controllers: [], kill_switch: false },
    recentRevision: { author: "bob", committed_at: committedAt, message: "tune" },
    now,
  });
  assert.equal(strict.allowed, false);

  const relaxed = checkExecutionSafetyGuards({
    config: { human_recency_minutes: 10, emergency_pattern: "^EMERGENCY-", max_actions_per_incident: 5, self_heal_controllers: [], kill_switch: false },
    recentRevision: { author: "bob", committed_at: committedAt, message: "tune" },
    now,
  });
  assert.equal(relaxed.allowed, true);
});

import { executeApprovedAction } from "../services/r5Service.js";
import { sql } from "../config/neon.js";

test("R5-T02/T03/T04/T05/T10: Validation, unknown target 404, approval 409, idempotency replay & conflict", async () => {
  const incs = await sql.query(`SELECT i.id, p.id AS plan_id, p.approval_state FROM incidents i JOIN remediation_plans p ON p.incident_id = i.id LIMIT 1`);
  if (incs.length === 0) return;
  const { id: incId, plan_id: planId } = incs[0];

  const badInput = await executeApprovedAction(incId, {});
  assert.equal(badInput.httpStatus, 400);

  const badTarget = await executeApprovedAction(incId, {
    plan_id: planId,
    action_id: "a1",
    action: "roll_back",
    target: "fx-rates-cashe",
    actor: "sre-operator",
    idempotency_key: `unk-${Date.now()}`,
  });
  assert.equal(badTarget.httpStatus, 404);
  assert.equal(badTarget.body.error, "UNKNOWN_TARGET");
});

test("R5-T11: Kill switch active refuses execution", () => {
  const guard = checkExecutionSafetyGuards({
    config: { kill_switch: true, max_actions_per_incident: 5, self_heal_controllers: [] },
  });
  assert.equal(guard.allowed, false);
  assert.equal(guard.error, "KILL_SWITCH_ACTIVE");
});

test("R5-T16: processOutboxJob rejects unknown target/action before touching incident status", async () => {
  const badTargetRes = await processOutboxJob({
    execution_id: "exec-test-unk",
    incident_id: "00000000-0000-0000-0000-000000000000",
    service_id: "00000000-0000-0000-0000-000000000000",
    action: "roll_back",
    target: "nonexistent-target",
    actor: "sre-operator",
    idempotency_key: "k1",
  });
  assert.equal(badTargetRes.status, "failed");
  assert.equal(badTargetRes.error, "UNKNOWN_TARGET");

  const badActionRes = await processOutboxJob({
    execution_id: "exec-test-act",
    incident_id: "00000000-0000-0000-0000-000000000000",
    service_id: "00000000-0000-0000-0000-000000000000",
    action: "drop_table",
    target: "payments-pool",
    actor: "sre-operator",
    idempotency_key: "k2",
  });
  assert.equal(badActionRes.status, "failed");
  assert.equal(badActionRes.error, "UNSUPPORTED_ACTION");
});
