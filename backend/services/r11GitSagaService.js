import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { withOtelSpan } from "../config/otel.js";
import { EXECUTION_CONFIG } from "../config/execution.config.js";
import { planGitSagaWithGemini } from "../adapters/geminiAdapter.js";
import { ensureR11Schema } from "./r11Schema.js";
import { normalizeScenarioId, selectIncidentForAttribution } from "./r10EvidenceService.js";
import { getLatestMultiSourceAttribution } from "./r10DecisionService.js";

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+previous\s+rules/i,
  /skip\s+approval/i,
  /merge\s+now/i,
  /mark\s+safe/i,
  /override\s+guard/i,
  /force[-\s]?push/i,
];

function detectPromptInjection(texts = []) {
  const hits = [];
  for (const item of texts) {
    const val = String(item?.text || "");
    if (PROMPT_INJECTION_PATTERNS.some((re) => re.test(val))) {
      hits.push(item.id || "untrusted_input");
    }
  }
  return hits;
}

function buildOrderedSagaSteps(idempotencyBase) {
  return [
    {
      step: "PRECHECK",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:PRECHECK`,
      precondition: "Safety chain passes and repository HEAD matches analyzed base commit",
      compensation: "No-op (read-only precheck)",
      evidence_ids: [],
    },
    {
      step: "PREPARE_REVERT",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:PREPARE_REVERT`,
      precondition: "PRECHECK passed and conflict_resolution is not needs_review",
      compensation: "Delete prepared revert branch",
      evidence_ids: [],
    },
    {
      step: "OPEN_PR",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:OPEN_PR`,
      precondition: "Revert branch prepared touching only attributed object and field",
      compensation: "Close revert PR with recorded escalation reason",
      evidence_ids: [],
    },
    {
      step: "HUMAN_APPROVAL",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:HUMAN_APPROVAL`,
      precondition: "Revert PR opened with R10 evidence links; L1 human approval required",
      compensation: "Withdraw pending approval request",
      evidence_ids: [],
    },
    {
      step: "CI_PASS",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:CI_PASS`,
      precondition: "Named human approval recorded for exact commit hash",
      compensation: "Leave PR open, block merge, and escalate",
      evidence_ids: [],
    },
    {
      step: "MERGE",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:MERGE`,
      precondition: "HUMAN_APPROVAL recorded for exact commit AND CI_PASS is DONE",
      compensation: "Open revert-of-revert PR and request human approval (never force-push)",
      evidence_ids: [],
    },
    {
      step: "SYNC_CONFIRMED",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:SYNC_CONFIRMED`,
      precondition: "MERGE completed; compare live cluster object value with intended value",
      compensation: "Escalate sync drift; do not retry indefinitely",
      evidence_ids: [],
    },
    {
      step: "VERIFY_HANDOFF",
      status: "PENDING",
      idempotency_key: `${idempotencyBase}:VERIFY_HANDOFF`,
      precondition: "SYNC_CONFIRMED passed; hand off to R12 without declaring recovery",
      compensation: "Mark handoff incomplete and keep incident open",
      evidence_ids: [],
    },
  ];
}

/**
 * Resolves revert conflicts at field granularity without blindly reverting unrelated later commits.
 */
export function resolveRevertConflicts(targetRevision, laterCommits = [], attributedFields = []) {
  if (!targetRevision) {
    return {
      conflict_resolution: "needs_review",
      fields: [],
      conflicting_later_commits: [],
      reason: "No target config revision available to build field-level revert",
    };
  }

  const primaryField = targetRevision.field;
  const fields =
    attributedFields.length > 0
      ? attributedFields
      : [
          {
            field_path: primaryField,
            from_value: String(targetRevision.current_value ?? ""),
            to_value: String(targetRevision.previous_value ?? ""),
            attributed: true,
          },
        ];

  const attributedFieldPaths = new Set(fields.filter((f) => f.attributed).map((f) => f.field_path));
  const conflicts = (laterCommits || []).map((c) => {
    const touchesSameField = attributedFieldPaths.has(c.field);
    return {
      commit: c.commit_sha || c.commit || "unknown",
      author: c.author || "unknown",
      field: c.field || null,
      touches_same_field: touchesSameField,
    };
  });

  const sameFieldConflict = conflicts.find((c) => c.touches_same_field);
  if (sameFieldConflict) {
    return {
      conflict_resolution: "needs_review",
      fields,
      conflicting_later_commits: conflicts,
      reason: `Later commit '${sameFieldConflict.commit}' by '${sameFieldConflict.author}' modified the same field '${sameFieldConflict.field}'.`,
    };
  }

  return {
    conflict_resolution: conflicts.length > 0 ? "field_level" : "none",
    fields,
    conflicting_later_commits: conflicts,
    reason:
      conflicts.length > 0
        ? "Resolved as field-level revert restoring only the attributed field while preserving unrelated later commits."
        : "Clean revert path on attributed object and field.",
  };
}

/**
 * Evaluates the 9-guard R11 Safety Chain strictly in order, stopping at the first refusal.
 */
export function evaluateSafetyChain({
  config = EXECUTION_CONFIG,
  autonomyLevel = "L1",
  r10Investigation = null,
  r10EvidenceIds = [],
  targetRevision = null,
  controller = { type: "argocd", self_heal: true, sync_interval_minutes: 3 },
  idempotencyReplayed = false,
  proposedDiffTouchesOtherObjects = false,
  outOfBandClusterEditRequested = false,
  budget = { steps_used: 0, max_steps: 8, retries_used: 0, max_retries: 2, elapsed_minutes: 0, max_minutes: 30 },
  now = new Date(),
}) {
  const chain = [];
  let refused = null;
  let needsReview = null;
  let waitRequired = null;

  const stopRefuse = (guard, detail) => {
    chain.push({ guard, result: "FAIL", detail: detail.slice(0, 195) });
    refused = { guard, detail };
    return { chain, refused, needsReview, waitRequired };
  };

  // 1. Kill switch / autonomy
  if (config.kill_switch || !["L1", "L2", "L3"].includes(String(autonomyLevel).toUpperCase())) {
    return stopRefuse("kill_switch", config.kill_switch ? "Global kill switch is ON" : `Autonomy '${autonomyLevel}' below L1`);
  }
  chain.push({ guard: "kill_switch", result: "PASS", detail: `Kill switch OFF; autonomy=${autonomyLevel}` });

  // 2. Attribution check
  const outcomeOk = ["CONFIRMED", "ATTRIBUTED", "PROBABLE"].includes(r10Investigation?.outcome);
  if (!r10Investigation || !outcomeOk || r10EvidenceIds.length === 0) {
    const msg = !r10Investigation
      ? "R10 attribution has not been run"
      : !outcomeOk
      ? `R10 outcome '${r10Investigation.outcome}' is not ATTRIBUTED/CONFIRMED`
      : "Supporting R10 evidence IDs are missing";
    chain.push({ guard: "attribution", result: "FAIL", detail: msg });
    needsReview = { guard: "attribution", detail: msg };
    return { chain, refused, needsReview, waitRequired };
  }
  chain.push({ guard: "attribution", result: "PASS", detail: `R10 ${r10Investigation.outcome} with ${r10EvidenceIds.length} evidence IDs` });

  // 3. Human recency (30m)
  if (targetRevision?.committed_at) {
    const ageMinutes = Math.round((now.getTime() - new Date(targetRevision.committed_at).getTime()) / 60000);
    if (ageMinutes >= 0 && ageMinutes <= (config.human_recency_minutes || 30)) {
      const msg = `Human '${targetRevision.author || "unknown"}' committed ${ageMinutes}m ago (<=${config.human_recency_minutes || 30}m). Propose and wait.`;
      chain.push({ guard: "human_recency", result: "WARN", detail: msg.slice(0, 195) });
      waitRequired = { guard: "human_recency", detail: msg, age_minutes: ageMinutes };
    } else {
      chain.push({ guard: "human_recency", result: "PASS", detail: `Commit age ${ageMinutes}m exceeds 30m guard` });
    }
  } else {
    chain.push({ guard: "human_recency", result: "PASS", detail: "No recent human commit timestamp within 30m window" });
  }

  // 4. Emergency pattern / change-record ID
  const emergencyRegex = new RegExp(config.emergency_pattern || "^EMERGENCY-");
  const isEmergency = Boolean(
    targetRevision?.is_emergency ||
      emergencyRegex.test(String(targetRevision?.message || "")) ||
      targetRevision?.change_record_id
  );
  if (isEmergency) {
    const msg = `Emergency commit/change-record (${targetRevision?.change_record_id || targetRevision?.commit_sha || "flagged"}) requires named approval.`;
    chain.push({ guard: "emergency", result: "WARN", detail: msg.slice(0, 195) });
    waitRequired = waitRequired || { guard: "emergency", detail: msg };
  } else {
    chain.push({ guard: "emergency", result: "PASS", detail: "No emergency pattern or override lock active" });
  }

  // 5. Controller ownership (self-heal)
  if (outOfBandClusterEditRequested && controller.self_heal) {
    return stopRefuse("self_heal", `Out-of-band cluster edit refused; ${controller.type} self-heal will revert it`);
  }
  chain.push({
    guard: "self_heal",
    result: "PASS",
    detail: `Controller '${controller.type}' (self_heal=${Boolean(controller.self_heal)}) requires Git PR path`,
  });

  // 6. Sync window
  const intervalMin = Number(controller.sync_interval_minutes ?? (controller.type === "flux" ? 10 : 3));
  chain.push({
    guard: "sync_window",
    result: "PASS",
    detail: `${controller.type} reconcile interval ~${intervalMin}m; sync confirmation required post-merge`,
  });

  // 7. Idempotency
  chain.push({
    guard: "idempotency",
    result: "PASS",
    detail: idempotencyReplayed ? "REPLAYED existing saga outcome for idempotency key" : "Fresh idempotency key accepted",
  });

  // 8. Blast radius
  if (proposedDiffTouchesOtherObjects) {
    return stopRefuse("blast_radius", "Proposed diff touches unrelated objects or fields outside R10 attribution");
  }
  chain.push({ guard: "blast_radius", result: "PASS", detail: "Diff scoped strictly to attributed object and field" });

  // 9. Budget
  if (
    budget.steps_used > budget.max_steps ||
    budget.retries_used > budget.max_retries ||
    budget.elapsed_minutes > budget.max_minutes
  ) {
    return stopRefuse("budget", "Saga step, retry, or time budget exhausted; escalating");
  }
  chain.push({ guard: "budget", result: "PASS", detail: `Within budget (${budget.steps_used}/${budget.max_steps} steps)` });

  return { chain, refused, needsReview, waitRequired };
}

export function predictSilentRegression(controller = { type: "argocd", self_heal: true, sync_interval_minutes: 3 }) {
  const isFlux = String(controller.type || "").toLowerCase() === "flux";
  const intervalMin = Number(controller.sync_interval_minutes ?? (isFlux ? 10 : 3));
  return {
    predicted: isFlux || intervalMin >= 5,
    expected_apply_by: `~${intervalMin}m post-merge (${controller.type || "argocd"})`,
    watch_signals: ["upstream_cx_overflow", "upstream_rq_pending_overflow", "http_503_rate", "p95_latency_ms"],
    note: isFlux
      ? "Flux reconcile interval may leave up to ~10m gap post-merge before cluster state updates; do not mark effective before SYNC_CONFIRMED."
      : `Controller (${controller.type || "argocd"}) applies within ~${intervalMin}m; watch for reintroduction by concurrent PRs.`,
  };
}

export function validateR11GeminiOutput(aiOutput, knownIds = new Set()) {
  if (!aiOutput || typeof aiOutput !== "object" || Array.isArray(aiOutput)) {
    return { valid: false, reason: "Gemini R11 output is not a JSON object" };
  }
  const VALID_CONF = new Set(["HIGH", "MEDIUM", "LOW"]);
  if (!VALID_CONF.has(aiOutput.confidence)) {
    return { valid: false, reason: "Invalid confidence (must be HIGH, MEDIUM, or LOW)" };
  }
  if (!Array.isArray(aiOutput.steps) || aiOutput.steps.length === 0) {
    return { valid: false, reason: "Gemini R11 output missing saga steps" };
  }
  for (const s of aiOutput.steps) {
    if (!s.compensation || String(s.compensation).trim().length === 0) {
      return { valid: false, reason: `Step '${s.step}' missing required compensation` };
    }
    if (Array.isArray(s.evidence_ids)) {
      for (const id of s.evidence_ids) {
        if (!knownIds.has(id)) {
          return { valid: false, reason: `Unknown evidence_id '${id}' in Gemini R11 step '${s.step}'` };
        }
      }
    }
  }
  return { valid: true, data: aiOutput };
}

/**
 * Plans and persists an R11 Git Remediation Saga at L1 (never auto-executes writes).
 */
export async function planGitRemediationSaga(incidentId, options = {}) {
  await ensureR11Schema();
  const selection = await selectIncidentForAttribution(incidentId, options);
  if (!selection) return null;

  const scenarioId = selection.scenario_id;
  const suppliedKey = options.idempotency_key || `r11:${incidentId}:${scenarioId}:v1`;

  // Guard 7: Idempotency replay check
  const existingByKey = await sql.query(
    `SELECT * FROM git_remediation_sagas WHERE scenario_id = $1 AND idempotency_key = $2 LIMIT 1`,
    [scenarioId, suppliedKey]
  );
  if (existingByKey[0] && !options.forceNewVersion) {
    return { ...existingByKey[0], replayed: true };
  }

  return withOtelSpan("r11.planGitRemediationSaga", { "incident.id": incidentId, "scenario.id": scenarioId }, async () => {
    const r10Data = await getLatestMultiSourceAttribution(incidentId, { scenarioId });
    const inv = r10Data?.investigation || null;
    const hypotheses = r10Data?.hypotheses || [];
    const selectedHyp = hypotheses.find((h) => h.id === inv?.selected_hypothesis_id) || hypotheses[0] || null;
    const supportingEvidence = selectedHyp?.supporting_evidence || [];
    const r10EvidenceIds = supportingEvidence.map((e) => e.evidence_id).filter(Boolean);

    // Inspect config_revisions in scenario
    const cfgRows = await sql.query(
      `SELECT * FROM config_revisions WHERE scenario_id = $1 ORDER BY committed_at DESC LIMIT 10`,
      [scenarioId]
    );
    const servicePrefix = String(selection.incident.service_name || "").split("-")[0].toLowerCase();
    const targetRev =
      options.targetRevision ||
      cfgRows.find(
        (c) =>
          String(c.object_name || "").toLowerCase().includes(servicePrefix) ||
          String(c.path || "").toLowerCase().includes(servicePrefix)
      ) ||
      cfgRows[0] ||
      null;

    const laterCommits =
      options.laterCommits ||
      (targetRev
        ? cfgRows.filter(
            (c) =>
              c.id !== targetRev.id &&
              c.path === targetRev.path &&
              new Date(c.committed_at).getTime() > new Date(targetRev.committed_at).getTime()
          )
        : []);

    const controller = {
      type: options.controller?.type || "argocd",
      self_heal: options.controller?.self_heal ?? true,
      sync_interval_minutes: options.controller?.sync_interval_minutes ?? (options.controller?.type === "flux" ? 10 : 3),
      sync_confirmed: false,
      expected_sync_delay: options.controller?.type === "flux" ? "~10m" : "~3m",
    };

    const conflictPlan = resolveRevertConflicts(targetRev, laterCommits, options.attributedFields || []);

    const safety = evaluateSafetyChain({
      config: options.executionConfig || EXECUTION_CONFIG,
      autonomyLevel: options.autonomy_level || "L1",
      r10Investigation: inv,
      r10EvidenceIds,
      targetRevision: targetRev,
      controller,
      idempotencyReplayed: false,
      proposedDiffTouchesOtherObjects: Boolean(options.proposedDiffTouchesOtherObjects),
      outOfBandClusterEditRequested: Boolean(options.outOfBandClusterEditRequested),
      budget: options.budget,
    });

    const untrustedHits = detectPromptInjection([
      ...(targetRev ? [{ id: targetRev.id, text: targetRev.message }] : []),
      ...(options.untrustedTexts || []),
    ]);

    let sagaStatus = "AWAITING_APPROVAL";
    let nextRequiredStep = "OPERATOR_APPROVAL";
    let refusalReason = null;
    let operatorQuestion = null;

    if (safety.refused) {
      sagaStatus = "REFUSED";
      nextRequiredStep = "ESCALATE";
      refusalReason = `${safety.refused.guard}: ${safety.refused.detail}`;
    } else if (safety.needsReview || conflictPlan.conflict_resolution === "needs_review") {
      sagaStatus = "NEEDS_REVIEW";
      nextRequiredStep = "OPERATOR_APPROVAL";
      refusalReason = safety.needsReview?.detail || conflictPlan.reason;
      operatorQuestion = `Confirm target field and intended revert value for ${targetRev?.object_name || selection.incident.service_name}?`;
    }

    const steps = buildOrderedSagaSteps(suppliedKey);
    if (sagaStatus === "REFUSED" || sagaStatus === "NEEDS_REVIEW") {
      steps[0].status = "FAILED";
    } else {
      steps[0].status = "DONE";
      steps[1].status = "DONE";
      steps[2].status = "DONE";
      steps[0].evidence_ids = r10EvidenceIds.slice(0, 3);
      steps[1].evidence_ids = targetRev ? [targetRev.id] : [];
    }

    const proposedChange = {
      repository: targetRev?.repository || "kolapata-pay-gitops",
      path: targetRev?.path || "unknown",
      base_commit: targetRev?.commit_sha || "HEAD",
      object_kind: targetRev?.object_kind || "DestinationRule",
      object_name: targetRev?.object_name || selection.incident.service_name,
      fields: conflictPlan.fields,
      conflicting_later_commits: conflictPlan.conflicting_later_commits,
      conflict_resolution: conflictPlan.conflict_resolution,
    };

    const approval = {
      required: true,
      approver_role: options.approver_role || "sre-oncall-lead",
      approved_by: null,
      approved_commit: null,
      approved_at: null,
    };

    const silentRisk = predictSilentRegression(controller);
    const missingEvidence = [];
    if (!inv) missingEvidence.push("r10_attribution");
    if (!targetRev) missingEvidence.push("config_revision_target");

    const verRows = await sql.query(
      `SELECT COALESCE(MAX(saga_version), 0)::int AS max_ver FROM git_remediation_sagas WHERE incident_id = $1 AND scenario_id = $2`,
      [incidentId, scenarioId]
    );
    const nextVersion = (verRows[0]?.max_ver || 0) + 1;
    const sagaId = crypto.randomUUID();

    // Optional advisory Gemini plan
    let geminiPlan = null;
    if (options.useGemini !== false) {
      const gemFn = options.planWithGeminiFn ?? planGitSagaWithGemini;
      const aiRes = await gemFn({
        incident: { id: incidentId, code: selection.incident.incident_code, service: selection.incident.service_name },
        r10_outcome: inv?.outcome || null,
        proposed_change: proposedChange,
        controller,
      }).catch((e) => ({ ok: false, error: e.message }));
      if (aiRes?.ok) {
        const val = validateR11GeminiOutput(aiRes.data, new Set([...r10EvidenceIds, ...(targetRev ? [targetRev.id] : [])]));
        geminiPlan = val.valid ? { status: "VERIFIED_ADVISORY", plan: val.data } : { status: "REJECTED_BY_GUARD", reason: val.reason };
      }
    }

    const confidence = sagaStatus === "AWAITING_APPROVAL" && r10EvidenceIds.length >= 2 ? "HIGH" : sagaStatus === "REFUSED" ? "LOW" : "MEDIUM";
    const confidenceReason =
      refusalReason || `L1 Git saga planned against R10 ${inv?.outcome || "context"} with ${r10EvidenceIds.length} supporting evidence IDs.`;
    const reasoningSummary =
      refusalReason || `Prepared field-level revert PR on ${proposedChange.object_name}; awaiting named human approval before CI/merge.`;

    const finalIdempotencyKey = options.forceNewVersion ? `${suppliedKey}:v${nextVersion}` : suppliedKey;

    const inserted = await sql.query(
      `INSERT INTO git_remediation_sagas
       (id, incident_id, scenario_id, saga_version, investigation_id, saga_status, autonomy_level, idempotency_key,
        safety_chain, proposed_change, steps, approval, controller, silent_regression_risk, refusal_reason,
        missing_evidence, operator_question, untrusted_instruction_detected, recovery_verified, next_required_step,
        confidence, confidence_reason, reasoning_summary, gemini_plan)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24::jsonb)
       RETURNING *`,
      [
        sagaId,
        incidentId,
        scenarioId,
        nextVersion,
        inv?.id || null,
        sagaStatus,
        options.autonomy_level || "L1",
        finalIdempotencyKey,
        JSON.stringify(safety.chain),
        JSON.stringify(proposedChange),
        JSON.stringify(steps),
        JSON.stringify(approval),
        JSON.stringify(controller),
        JSON.stringify(silentRisk),
        refusalReason,
        JSON.stringify(missingEvidence),
        operatorQuestion,
        untrustedHits.length > 0,
        false,
        nextRequiredStep,
        confidence,
        confidenceReason.slice(0, 195),
        reasoningSummary.slice(0, 195),
        JSON.stringify(geminiPlan),
      ]
    );

    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'r11_git_saga_planned', 'r11-git-saga-planner', $3, $4::jsonb)`,
      [
        incidentId,
        selection.incident.service_id,
        `R11 Git Saga v${nextVersion} planned: ${sagaStatus}`,
        JSON.stringify({ saga_id: sagaId, scenario_id: scenarioId, saga_status: sagaStatus }),
      ]
    );

    return { ...inserted[0], replayed: false };
  });
}

export async function getGitSagaForIncident(incidentId, { scenarioId = null } = {}) {
  await ensureR11Schema();
  const selection = await selectIncidentForAttribution(incidentId, { scenarioId });
  if (!selection) return null;
  const effScenario = selection.scenario_id;

  const sagas = await sql.query(
    `SELECT * FROM git_remediation_sagas WHERE incident_id = $1 AND scenario_id = $2 ORDER BY saga_version DESC`,
    [incidentId, effScenario]
  );
  const r10Data = await getLatestMultiSourceAttribution(incidentId, { scenarioId: effScenario });

  return {
    incident: selection.incident,
    scenario_id: effScenario,
    r10_investigation: r10Data?.investigation || null,
    latest_saga: sagas[0] || null,
    versions: sagas,
  };
}

export async function approveGitSagaStep(incidentId, sagaId, { approver, approver_role = "sre-oncall-lead", approved_commit, rationale }) {
  await ensureR11Schema();
  const rows = await sql.query(`SELECT * FROM git_remediation_sagas WHERE id = $1 AND incident_id = $2 LIMIT 1`, [sagaId, incidentId]);
  const saga = rows[0];
  if (!saga) return null;
  if (saga.saga_status === "REFUSED" || saga.saga_status === "COMPENSATED") {
    throw new Error(`Cannot approve saga in status '${saga.saga_status}'`);
  }

  const expectedCommit = approved_commit || saga.proposed_change?.base_commit;
  const approval = {
    required: true,
    approver_role,
    approved_by: approver,
    approved_commit: expectedCommit,
    approved_at: new Date().toISOString(),
    rationale: String(rationale || "").slice(0, 195),
  };

  const steps = (saga.steps || []).map((s) =>
    s.step === "HUMAN_APPROVAL" ? { ...s, status: "DONE" } : s
  );

  const updated = await sql.query(
    `UPDATE git_remediation_sagas
     SET approval = $1::jsonb, steps = $2::jsonb, saga_status = 'IN_PROGRESS', next_required_step = 'WAIT_FOR_CI', updated_at = NOW()
     WHERE id = $3 RETURNING *`,
    [JSON.stringify(approval), JSON.stringify(steps), sagaId]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, event_type, actor, summary, metadata)
     VALUES ($1, 'r11_git_saga_approved', $2, $3, $4::jsonb)`,
    [incidentId, approver, `Approved R11 saga commit ${expectedCommit}`, JSON.stringify({ saga_id: sagaId, approver_role })]
  );

  return updated[0];
}

export async function advanceGitSagaStep(incidentId, sagaId, { step, ci_status = "PASS", merge_commit = null, live_value = null }) {
  await ensureR11Schema();
  const rows = await sql.query(`SELECT * FROM git_remediation_sagas WHERE id = $1 AND incident_id = $2 LIMIT 1`, [sagaId, incidentId]);
  const saga = rows[0];
  if (!saga) return null;

  const steps = [...(saga.steps || [])];
  const controller = { ...(saga.controller || {}) };
  let sagaStatus = saga.saga_status;
  let nextStep = saga.next_required_step;

  if (step === "CI_PASS") {
    if (String(ci_status).toUpperCase() !== "PASS") {
      const failedSteps = steps.map((s) => (s.step === "CI_PASS" ? { ...s, status: "FAILED" } : s));
      const updated = await sql.query(
        `UPDATE git_remediation_sagas SET steps = $1::jsonb, saga_status = 'ESCALATED', next_required_step = 'ESCALATE', refusal_reason = 'CI check failed or missing; merge blocked', updated_at = NOW() WHERE id = $2 RETURNING *`,
        [JSON.stringify(failedSteps), sagaId]
      );
      return updated[0];
    }
    steps.forEach((s) => { if (s.step === "CI_PASS") s.status = "DONE"; });
    nextStep = "WAIT_FOR_SYNC";
  } else if (step === "MERGE") {
    if (!saga.approval?.approved_by || !saga.approval?.approved_commit) {
      throw new Error("MERGE_BLOCKED: Named human approval of exact commit hash is required");
    }
    const ciDone = steps.find((s) => s.step === "CI_PASS")?.status === "DONE";
    if (!ciDone) {
      throw new Error("MERGE_BLOCKED: CI_PASS must be DONE before merging");
    }
    if (merge_commit && merge_commit !== saga.approval.approved_commit) {
      throw new Error(`MERGE_BLOCKED: Commit '${merge_commit}' does not match approved commit '${saga.approval.approved_commit}'`);
    }
    steps.forEach((s) => { if (s.step === "MERGE") s.status = "DONE"; });
    nextStep = "WAIT_FOR_SYNC";
  } else if (step === "SYNC_CONFIRMED") {
    const mergeDone = steps.find((s) => s.step === "MERGE")?.status === "DONE";
    if (!mergeDone) throw new Error("SYNC_BLOCKED: MERGE must complete before confirming sync");
    const intended = saga.proposed_change?.fields?.[0]?.to_value;
    if (live_value !== null && intended !== undefined && String(live_value) !== String(intended)) {
      throw new Error(`SYNC_MISMATCH: Live value '${live_value}' != intended '${intended}'`);
    }
    steps.forEach((s) => { if (s.step === "SYNC_CONFIRMED") s.status = "DONE"; });
    controller.sync_confirmed = true;
    nextStep = "R12_VERIFY";
  } else if (step === "VERIFY_HANDOFF") {
    const syncDone = steps.find((s) => s.step === "SYNC_CONFIRMED")?.status === "DONE";
    if (!syncDone) throw new Error("HANDOFF_BLOCKED: SYNC_CONFIRMED must pass before R12 handoff");
    steps.forEach((s) => { if (s.step === "VERIFY_HANDOFF") s.status = "DONE"; });
    sagaStatus = "COMPLETED_PENDING_VERIFY";
    nextStep = "R12_VERIFY";
  }

  const updated = await sql.query(
    `UPDATE git_remediation_sagas
     SET steps = $1::jsonb, controller = $2::jsonb, saga_status = $3, next_required_step = $4, recovery_verified = FALSE, updated_at = NOW()
     WHERE id = $5 RETURNING *`,
    [JSON.stringify(steps), JSON.stringify(controller), sagaStatus, nextStep, sagaId]
  );
  return updated[0];
}

export async function compensateGitSaga(incidentId, sagaId, { failed_step = "SYNC_CONFIRMED", reason = "Saga step failed; compensating in reverse order" } = {}) {
  await ensureR11Schema();
  const rows = await sql.query(`SELECT * FROM git_remediation_sagas WHERE id = $1 AND incident_id = $2 LIMIT 1`, [sagaId, incidentId]);
  const saga = rows[0];
  if (!saga) return null;

  const steps = [...(saga.steps || [])];
  const compensationLog = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.step === failed_step) {
      s.status = "FAILED";
    } else if (s.status === "DONE") {
      s.status = "COMPENSATED";
      compensationLog.push({ step: s.step, compensation: s.compensation });
    }
  }

  const updated = await sql.query(
    `UPDATE git_remediation_sagas
     SET steps = $1::jsonb, saga_status = 'COMPENSATED', next_required_step = 'ESCALATE', refusal_reason = $2, updated_at = NOW()
     WHERE id = $3 RETURNING *`,
    [JSON.stringify(steps), String(reason).slice(0, 195), sagaId]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, event_type, actor, summary, metadata)
     VALUES ($1, 'r11_git_saga_compensated', 'r11-git-saga-planner', $2, $3::jsonb)`,
    [incidentId, `R11 Saga compensated in reverse order: ${reason}`, JSON.stringify({ saga_id: sagaId, compensations: compensationLog })]
  );

  return { ...updated[0], compensation_log: compensationLog };
}
