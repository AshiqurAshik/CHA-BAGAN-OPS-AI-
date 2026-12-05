import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";
import { evaluateServiceSlo } from "./sloService.js";
import { collectIncidentEvidence, getIncidentById } from "./r2EvidenceService.js";
import { startAttribution, submitHumanReview } from "./r2Service.js";
import { runBlastRadiusAssessment } from "./r3Service.js";
import { decideRecoveryPlan, generateRecoveryPlan, getRecoveryPlan } from "./r4Service.js";
import { executeApprovedAction } from "./r5Service.js";
import { resolveScenarioForIncident, verifyIncidentRecovery } from "./r6VerificationService.js";
import { emitOptimizationEvent } from "./optimizationQueueService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/workflow_runs_schema.sql");

const STAGE_ORDER = ["R1", "R2", "R3", "R4", "R5", "R6"];

let ensurePromise = null;

async function queryRows(text, params = []) {
  const res = await sql.query(text, params);
  return Array.isArray(res) ? res : (res?.rows || []);
}

export async function ensureWorkflowSchema() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      const raw = await fs.readFile(SCHEMA_PATH, "utf8");
      const statements = raw
        .replace(/^\s*--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await sql.query(stmt);
      }
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

function defaultStages() {
  const stages = {};
  for (const key of STAGE_ORDER) {
    stages[key] = {
      status: "PENDING",
      started_at: null,
      finished_at: null,
      duration_ms: null,
      result: null,
      error: null,
    };
  }
  return stages;
}

function appendAudit(auditTrail, stage, event, detail) {
  const list = Array.isArray(auditTrail) ? [...auditTrail] : [];
  list.push({
    timestamp: new Date().toISOString(),
    stage,
    event,
    detail,
  });
  return list.slice(-50);
}

export async function getWorkflowRun(incidentId) {
  await ensureWorkflowSchema();
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const rows = await queryRows(
    `SELECT * FROM incident_workflow_runs WHERE incident_id = $1 LIMIT 1`,
    [incidentId]
  );
  if (rows[0]) return rows[0];

  return {
    id: null,
    incident_id: incidentId,
    overall_status: "IDLE",
    current_stage: "R1",
    pause_requested: false,
    stages: defaultStages(),
    audit_trail: [],
    started_at: null,
    updated_at: null,
  };
}

async function upsertWorkflowRun(incidentId, state) {
  const rows = await queryRows(
    `INSERT INTO incident_workflow_runs
     (incident_id, overall_status, current_stage, pause_requested, stages, audit_trail, started_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, COALESCE($7::timestamptz, NOW()), NOW())
     ON CONFLICT (incident_id)
     DO UPDATE SET
       overall_status = EXCLUDED.overall_status,
       current_stage = EXCLUDED.current_stage,
       pause_requested = EXCLUDED.pause_requested,
       stages = EXCLUDED.stages,
       audit_trail = EXCLUDED.audit_trail,
       started_at = COALESCE(incident_workflow_runs.started_at, EXCLUDED.started_at),
       updated_at = NOW()
     RETURNING *`,
    [
      incidentId,
      state.overall_status,
      state.current_stage,
      Boolean(state.pause_requested),
      JSON.stringify(state.stages),
      JSON.stringify(state.audit_trail),
      state.started_at || null,
    ]
  );
  emitOptimizationEvent("incident:workflow", {
    incident_id: incidentId,
    workflow: rows[0],
  });
  return rows[0];
}

async function isPauseRequested(incidentId) {
  const rows = await queryRows(
    `SELECT pause_requested FROM incident_workflow_runs WHERE incident_id = $1 LIMIT 1`,
    [incidentId]
  );
  return Boolean(rows[0]?.pause_requested);
}

async function executeSingleStage(stageKey, incident, context) {
  const incidentId = incident.id;
  const scenarioId = context.scenarioId;

  if (stageKey === "R1") {
    const sloEval = await evaluateServiceSlo({
      serviceId: incident.service_id,
      scenarioId,
      persist: true,
    });
    return {
      status: "COMPLETED",
      result: {
        sli_percent: sloEval?.sli?.sli_percent ?? null,
        error_rate_percent: sloEval?.sli?.error_rate_percent ?? null,
        raw_error_rate_percent: sloEval?.sli?.raw_error_rate_percent ?? null,
        error_budget: sloEval?.sli?.error_budget || sloEval?.error_budget || null,
        decision: sloEval?.decision?.status || sloEval?.burn_rate?.status || "EVALUATED",
      },
    };
  }

  if (stageKey === "R2") {
    const collected = await collectIncidentEvidence(incident);
    const attr = await startAttribution(incidentId, { force: true });
    const attrPayload = attr?.attribution || {};
    const attrStatus = attr?.status || attrPayload.investigation_status || "UNATTRIBUTED";
    const evidenceCounts = attrPayload.evidence_counts || {
      metrics: collected?.metrics?.length || 0,
      logs: collected?.logs?.length || 0,
      traces: collected?.traces?.length || 0,
      config_revisions: collected?.config_revisions?.length || 0,
      unique_evidence_total:
        (collected?.metrics?.length || 0) +
        (collected?.logs?.length || 0) +
        (collected?.traces?.length || 0) +
        (collected?.config_revisions?.length || 0),
      r9_correlation_count: attrPayload.r9_correlation_count ?? 0,
      r9_completeness_status: attrPayload.r9_completeness_status || null,
    };

    if (attrStatus === "NEEDS_REVIEW" || attrStatus === "UNATTRIBUTED") {
      const reasons = attrPayload.backend_validation?.reasons || [];
      return {
        status: "AWAITING_APPROVAL",
        error: reasons.length
          ? `R2 requires human review: ${reasons.join("; ")}`
          : `R2 attribution returned ${attrStatus}; human review is required before proceeding to R3.`,
        result: {
          status: attrStatus,
          evidence_count: evidenceCounts.unique_evidence_total,
          evidence_counts: evidenceCounts,
          deterministic_mechanism: attrPayload.deterministic_mechanism || null,
          ai_proposed: attrPayload.ai_proposed || null,
          backend_validation: attrPayload.backend_validation || null,
          missing_evidence: attrPayload.missing_evidence || [],
        },
      };
    }
    return {
      status: "COMPLETED",
      result: {
        status: attrStatus,
        evidence_count: evidenceCounts.unique_evidence_total,
        evidence_counts: evidenceCounts,
        deterministic_mechanism: attrPayload.deterministic_mechanism || null,
        validated_attribution: attrPayload.validated_attribution || null,
        ai_proposed: attrPayload.ai_proposed || null,
      },
    };
  }

  if (stageKey === "R3") {
    const br = await runBlastRadiusAssessment(incidentId, { force: true });
    if (!br || br.severity === "UNATTRIBUTED") {
      return {
        status: "FAILED",
        error: "Blast radius assessment could not determine incident severity.",
        result: br || null,
      };
    }
    return {
      status: "COMPLETED",
      result: {
        severity: br.severity,
        affected_services: br.affected_services || [],
        user_visible_error_rate_pct: br.user_visible_error_rate_pct ?? br.user_error_rate ?? 0,
        internal_error_rate_pct: br.internal_error_rate_pct ?? br.internal_error_rate ?? 0,
        retry_amplification_factor: br.retry_amplification_factor ?? br.amplification ?? 1,
      },
    };
  }

  if (stageKey === "R4") {
    const plan = await generateRecoveryPlan(incidentId, { force: true });
    if (!plan?.id) {
      return {
        status: "FAILED",
        error: "Recovery plan generation failed.",
        result: null,
      };
    }
    context.plan = plan;
    return {
      status: "COMPLETED",
      result: {
        plan_id: plan.id,
        ladder_level: plan.ladder_level,
        recommended: plan.actions?.recommended || null,
        requires_approval: Boolean(plan.requires_approval),
        approval_status: plan.approval_state || plan.approval_status || "PROPOSED",
        idempotency_class: plan.idempotency_class || "IDEMPOTENT",
        reversibility_class: plan.reversibility_class || "REVERSIBLE",
      },
    };
  }

  if (stageKey === "R5") {
    const plan = context.plan || (await getRecoveryPlan(incidentId));
    const approvalState = plan?.approval_state || plan?.approval_status;
    if (!plan?.id) {
      return {
        status: "FAILED",
        error: "No R4 recovery plan found for R5 execution.",
        result: null,
      };
    }
    if (approvalState === "REJECTED") {
      return {
        status: "FAILED",
        error: "Recovery plan was rejected by operator.",
        result: { plan_id: plan.id, approval_status: approvalState },
      };
    }
    if (plan.requires_approval && approvalState !== "APPROVED") {
      return {
        status: "AWAITING_APPROVAL",
        error: "Human approval required before executing R5 remediation.",
        result: {
          plan_id: plan.id,
          approval_status: approvalState || "PENDING",
          recommended: plan.actions?.recommended || null,
        },
      };
    }

    const rec = plan.actions?.recommended || {};
    const execRes = await executeApprovedAction(incidentId, {
      plan_id: plan.id,
      action_id: `act-${plan.ladder_level || 5}`,
      action: rec.action || "roll_back",
      target: rec.target || incident.service_name,
      actor: context.actor || "demo-operator",
      idempotency_key: `wf-${incidentId}-${plan.id}`,
    });

    if (execRes?.httpStatus >= 400) {
      return {
        status: "FAILED",
        error: execRes?.body?.message || execRes?.body?.error || "R5 remediation execution refused.",
        result: execRes?.body || null,
      };
    }

    return {
      status: "COMPLETED",
      result: {
        replayed: Boolean(execRes?.body?.replayed),
        idempotency_key: `wf-${incidentId}-${plan.id}`,
        previous_state: execRes?.body?.previous_state || null,
        resulting_state: execRes?.body?.resulting_state || null,
        execution_record: execRes?.body?.execution_record || null,
      },
    };
  }

  if (stageKey === "R6") {
    const ver = await verifyIncidentRecovery(incidentId);
    if (!ver || ver.error) {
      return {
        status: "FAILED",
        error: ver?.error || "R6 verification could not run.",
        result: ver || null,
      };
    }

    const decision = ver.decision || ver.outcome || "INSUFFICIENT_DATA";
    const isRecovered = decision === "RECOVERED" || ver.outcome === "recovery_verified";
    if (!isRecovered) {
      return {
        status: "FAILED",
        error: ver.reason || `Recovery verification returned ${decision}; incident remains open.`,
        result: {
          decision,
          outcome: ver.outcome || null,
          cause_removed: Boolean(ver.cause_removed),
          symptom_resolved: Boolean(ver.symptom_resolved),
          sli_before: ver.sli_before ?? null,
          sli_after: ver.sli_after ?? null,
          error_rate_after: ver.error_rate_after ?? null,
          p95_after_ms: ver.p95_after_ms ?? null,
          checks: ver.checks || [],
          closure_eligible: false,
        },
      };
    }

    return {
      status: "COMPLETED",
      result: {
        decision,
        outcome: ver.outcome || "recovery_verified",
        cause_removed: Boolean(ver.cause_removed),
        symptom_resolved: Boolean(ver.symptom_resolved),
        sli_before: ver.sli_before ?? null,
        sli_after: ver.sli_after ?? null,
        error_rate_after: ver.error_rate_after ?? null,
        p95_after_ms: ver.p95_after_ms ?? null,
        checks: ver.checks || [],
        closure_eligible: true,
        human_closure_required: true,
      },
    };
  }

  throw new Error(`Unknown stage: ${stageKey}`);
}

async function runFromStage(
  incidentId,
  { startIndex = 0, actor = "demo-operator", forceRestart = false, allowRunning = false } = {}
) {
  await ensureWorkflowSchema();
  const incident = await getIncidentById(incidentId);
  if (!incident) throw new Error("Incident not found");

  const existing = await getWorkflowRun(incidentId);
  if (existing.overall_status === "RUNNING" && !forceRestart && !allowRunning) {
    return existing;
  }

  const stages = forceRestart ? defaultStages() : { ...defaultStages(), ...(existing.stages || {}) };
  let auditTrail = forceRestart ? [] : [...(existing.audit_trail || [])];
  const startedAt = forceRestart || !existing.started_at ? new Date().toISOString() : existing.started_at;
  const scenarioId = (await resolveScenarioForIncident(incident)) || "DEMO";
  const context = { scenarioId, actor, plan: null };

  let state = await upsertWorkflowRun(incidentId, {
    overall_status: "RUNNING",
    current_stage: STAGE_ORDER[startIndex] || "R1",
    pause_requested: false,
    stages,
    audit_trail: appendAudit(auditTrail, STAGE_ORDER[startIndex] || "R1", "workflow_started", `Actor=${actor}`),
    started_at: startedAt,
  });

  for (let idx = startIndex; idx < STAGE_ORDER.length; idx++) {
    const key = STAGE_ORDER[idx];

    if (stages[key]?.status === "COMPLETED") {
      continue;
    }

    if (idx > startIndex && (await isPauseRequested(incidentId))) {
      state = await upsertWorkflowRun(incidentId, {
        overall_status: "PAUSED",
        current_stage: key,
        pause_requested: false,
        stages,
        audit_trail: appendAudit(state.audit_trail, key, "workflow_paused", `Paused before ${key}`),
        started_at: startedAt,
      });
      return state;
    }

    const stageStart = Date.now();
    stages[key] = {
      ...stages[key],
      status: "RUNNING",
      started_at: new Date(stageStart).toISOString(),
      error: null,
    };

    state = await upsertWorkflowRun(incidentId, {
      overall_status: "RUNNING",
      current_stage: key,
      pause_requested: false,
      stages,
      audit_trail: appendAudit(state.audit_trail, key, "stage_started", `Executing ${key}`),
      started_at: startedAt,
    });

    try {
      const outcome = await executeSingleStage(key, incident, context);
      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - stageStart;

      stages[key] = {
        status: outcome.status,
        started_at: stages[key].started_at,
        finished_at: finishedAt,
        duration_ms: durationMs,
        result: outcome.result || null,
        error: outcome.error || null,
      };

      if (outcome.status === "AWAITING_APPROVAL") {
        state = await upsertWorkflowRun(incidentId, {
          overall_status: "AWAITING_APPROVAL",
          current_stage: key,
          pause_requested: false,
          stages,
          audit_trail: appendAudit(state.audit_trail, key, "awaiting_approval", outcome.error),
          started_at: startedAt,
        });
        return state;
      }

      if (outcome.status === "FAILED") {
        state = await upsertWorkflowRun(incidentId, {
          overall_status: "FAILED",
          current_stage: key,
          pause_requested: false,
          stages,
          audit_trail: appendAudit(state.audit_trail, key, "stage_failed", outcome.error),
          started_at: startedAt,
        });
        return state;
      }

      state = await upsertWorkflowRun(incidentId, {
        overall_status: idx === STAGE_ORDER.length - 1 ? "COMPLETED" : "RUNNING",
        current_stage: idx === STAGE_ORDER.length - 1 ? "R6" : STAGE_ORDER[idx + 1],
        pause_requested: false,
        stages,
        audit_trail: appendAudit(state.audit_trail, key, "stage_completed", `${key} completed in ${durationMs}ms`),
        started_at: startedAt,
      });
    } catch (err) {
      const durationMs = Date.now() - stageStart;
      stages[key] = {
        ...stages[key],
        status: "FAILED",
        finished_at: new Date().toISOString(),
        duration_ms: durationMs,
        error: err.message,
      };
      state = await upsertWorkflowRun(incidentId, {
        overall_status: "FAILED",
        current_stage: key,
        pause_requested: false,
        stages,
        audit_trail: appendAudit(state.audit_trail, key, "stage_error", err.message),
        started_at: startedAt,
      });
      return state;
    }
  }

  return state;
}

export async function startCompleteWorkflow(incidentId, { actor = "demo-operator" } = {}) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;

  if (["PAUSED", "AWAITING_APPROVAL", "FAILED"].includes(current.overall_status)) {
    return resumeWorkflow(incidentId, { actor });
  }
  if (current.overall_status === "COMPLETED") {
    return current;
  }
  return runFromStage(incidentId, { startIndex: 0, actor, forceRestart: true });
}

export async function pauseWorkflow(incidentId, { actor = "demo-operator" } = {}) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;
  if (current.overall_status === "COMPLETED" || current.overall_status === "IDLE") {
    return current;
  }

  const stages = { ...defaultStages(), ...(current.stages || {}) };
  if (stages[current.current_stage]?.status === "PENDING") {
    stages[current.current_stage].status = "PAUSED";
  }

  return upsertWorkflowRun(incidentId, {
    overall_status: "PAUSED",
    current_stage: current.current_stage,
    pause_requested: true,
    stages,
    audit_trail: appendAudit(current.audit_trail, current.current_stage, "pause_requested", `Paused by ${actor}`),
    started_at: current.started_at,
  });
}

export async function resumeWorkflow(incidentId, { actor = "demo-operator" } = {}) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;
  const stages = current.stages || defaultStages();
  const firstIncomplete = STAGE_ORDER.findIndex((k) => stages[k]?.status !== "COMPLETED");
  if (firstIncomplete === -1) return current;

  return runFromStage(incidentId, { startIndex: firstIncomplete, actor, forceRestart: false, allowRunning: true });
}

export async function retryFailedStage(incidentId, { actor = "demo-operator" } = {}) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;
  const stages = { ...defaultStages(), ...(current.stages || {}) };
  const failedIdx = STAGE_ORDER.findIndex((k) => stages[k]?.status === "FAILED");
  const targetIdx = failedIdx !== -1 ? failedIdx : STAGE_ORDER.findIndex((k) => stages[k]?.status !== "COMPLETED");
  if (targetIdx === -1) return current;

  const key = STAGE_ORDER[targetIdx];
  stages[key] = { ...stages[key], status: "PENDING", error: null };
  await upsertWorkflowRun(incidentId, {
    overall_status: "PAUSED",
    current_stage: key,
    pause_requested: false,
    stages,
    audit_trail: appendAudit(current.audit_trail, key, "stage_retry", `Retrying ${key} by ${actor}`),
    started_at: current.started_at,
  });

  return runFromStage(incidentId, { startIndex: targetIdx, actor, forceRestart: false, allowRunning: true });
}

export async function approveAndResumeWorkflow(
  incidentId,
  { actor = "demo-operator", explanation = "", corrected_cause = null } = {}
) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;

  if (current.current_stage === "R2" && current.overall_status === "AWAITING_APPROVAL") {
    const stages = { ...defaultStages(), ...(current.stages || {}) };
    const r2Result = stages.R2?.result || {};
    const hasEvidence =
      (r2Result.evidence_count ?? 0) > 0 ||
      (r2Result.evidence_counts?.unique_evidence_total ?? 0) > 0 ||
      (r2Result.evidence_counts?.r9_correlation_count ?? 0) > 0;
    if (!hasEvidence && !corrected_cause) {
      throw new Error("Cannot approve R2 without supporting evidence or a human-supplied corrected cause.");
    }

    const review = await submitHumanReview(incidentId, {
      action: corrected_cause ? "correct" : "confirm",
      corrected_cause,
      explanation: explanation || "Human reviewer verified R2 attribution and evidence.",
      reviewer: actor,
    });

    stages.R2 = {
      ...stages.R2,
      status: review?.status === "ATTRIBUTED" ? "COMPLETED" : "AWAITING_APPROVAL",
      finished_at: new Date().toISOString(),
      error: null,
      result: {
        ...r2Result,
        status: review?.status || "ATTRIBUTED",
        human_review: review?.human_review || null,
      },
    };

    await upsertWorkflowRun(incidentId, {
      overall_status: "RUNNING",
      current_stage: "R3",
      pause_requested: false,
      stages,
      audit_trail: appendAudit(
        current.audit_trail,
        "R2",
        "r2_human_approved",
        `Approved by ${actor}: ${explanation || "Confirmed"}`
      ),
      started_at: current.started_at,
    });

    return resumeWorkflow(incidentId, { actor });
  }

  const res = await decideRecoveryPlan(incidentId, "APPROVED", actor);
  if (res?.error) {
    throw new Error(res.error);
  }
  return resumeWorkflow(incidentId, { actor });
}

export async function rejectAndPauseWorkflow(
  incidentId,
  { actor = "demo-operator", reason = "Rejected by operator" } = {}
) {
  const current = await getWorkflowRun(incidentId);
  if (!current) return null;
  const stages = { ...defaultStages(), ...(current.stages || {}) };

  if (current.current_stage === "R2") {
    await submitHumanReview(incidentId, {
      action: "reject",
      explanation: reason,
      reviewer: actor,
    });
    stages.R2 = {
      ...stages.R2,
      status: "FAILED",
      error: `R2 attribution rejected by ${actor}: ${reason}`,
    };
    return upsertWorkflowRun(incidentId, {
      overall_status: "FAILED",
      current_stage: "R2",
      pause_requested: false,
      stages,
      audit_trail: appendAudit(current.audit_trail, "R2", "r2_human_rejected", reason),
      started_at: current.started_at,
    });
  }

  const res = await decideRecoveryPlan(incidentId, "REJECTED", actor);
  if (res?.error) {
    throw new Error(res.error);
  }
  stages.R5 = {
    ...stages.R5,
    status: "FAILED",
    error: `Plan rejected by ${actor}: ${reason}`,
  };
  return upsertWorkflowRun(incidentId, {
    overall_status: "FAILED",
    current_stage: "R5",
    pause_requested: false,
    stages,
    audit_trail: appendAudit(current.audit_trail, "R5", "plan_rejected", reason),
    started_at: current.started_at,
  });
}
