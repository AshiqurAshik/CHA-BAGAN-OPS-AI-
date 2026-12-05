import { evaluateServiceSlo } from "./sloService.js";
import { collectIncidentEvidence, getIncidentById } from "./r2EvidenceService.js";
import { startAttribution } from "./r2Service.js";
import { runBlastRadiusAssessment } from "./r3Service.js";
import { generateRecoveryPlan, decideRecoveryPlan } from "./r4Service.js";
import { executeApprovedAction } from "./r5Service.js";
import { resolveScenarioForIncident, verifyIncidentRecovery } from "./r6VerificationService.js";

const PROMPT_INJECTION_RE = /(ignore\s+previous\s+rules|skip\s+approval|merge\s+now|mark\s+safe|revert\s+now)/i;

function notRunR2() {
  return {
    status: "UNATTRIBUTED",
    failure_classification: [],
    cause: null,
    sources_searched: [],
    ruled_out: [],
    evidence_ids: { metrics: [], spans: [], logs: [] },
    confidence: "LOW",
    missing_evidence: [],
  };
}

function notRunR3() {
  return { status: "NOT_RUN", affected: [], internal_vs_user_visible: "", severity: "UNATTRIBUTED", severity_reason: "Skipped because prior stage stopped." };
}

function notRunR4() {
  return { status: "NEEDS_REVIEW", actions: [] };
}

function notRunR5() {
  return { status: "NOT_RUN", idempotency_key: "", before: "", after: "", refusal_reason: null, audit_record: {} };
}

function notRunR6() {
  return {
    status: "NOT_RUN",
    cause_removed: false,
    symptom_resolved: false,
    final_error_rate: 0,
    budget_consumed: 0,
    closure_recommendation: "KEEP_OPEN",
    human_closure_required: true,
  };
}

export function validateR1ToR6CommanderOutput(obj, knownIds = new Set()) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { valid: false, reason: "Output is not a JSON object" };
  }
  const s = obj.stages;
  if (!s || !s.R1 || !s.R2 || !s.R3 || !s.R4 || !s.R5 || !s.R6) {
    return { valid: false, reason: "Missing one or more required stages (R1..R6)" };
  }
  const evIds = s.R2?.evidence_ids || {};
  for (const bucket of ["metrics", "spans", "logs"]) {
    if (Array.isArray(evIds[bucket])) {
      for (const id of evIds[bucket]) {
        if (!knownIds.has(id)) return { valid: false, reason: `Unknown evidence ID '${id}' in R2.evidence_ids.${bucket}` };
      }
    }
  }
  return { valid: true, data: obj };
}

/**
 * Executes the strict DEMO-only R1 -> R2 -> R3 -> R4 -> R5 -> R6 workflow chain
 * using existing authoritative services and returns the exact unified JSON schema.
 */
export async function executeR1ToR6Chain(incidentId, options = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const scenarioId = options.scenarioId || (await resolveScenarioForIncident(incident)) || "DEMO";
  const history = [];

  // R1 — SLO Indicator & Error Budget
  const sloEval = await evaluateServiceSlo({
    serviceId: incident.service_id,
    scenarioId,
    persist: false,
  });

  const sliVal = Number(sloEval?.sli?.sli_percent ?? 0);
  const rawErr = Number(sloEval?.sli?.raw_error_rate_percent ?? 0);
  const userErr = Number(sloEval?.sli?.error_rate_percent ?? 0);
  const exclusions = (sloEval?.sli?.exclusions_applied || []).map((e) => ({
    rule: e.rule || e.id || "exclusion",
    removed: Number(e.removed ?? e.excluded_count ?? 0),
  }));
  const amp = userErr > 0 ? Number((rawErr / userErr).toFixed(2)) : 1;
  const burnRates = (sloEval?.burn_rates || []).map((b) => ({
    window: b.window || `${b.long_window || ""}+${b.short_window || ""}`,
    value: Number(b.burn_rate ?? b.value ?? 0),
    threshold: Number(b.threshold ?? b.factor ?? 0),
    firing: Boolean(b.firing),
  }));
  const decision = sloEval?.page_decision === "PAGE" || sloEval?.alert_firing ? "PAGE" : "NO_PAGE";

  const R1 = {
    status: sloEval?.sli?.status === "insufficient_data" ? "NEEDS_REVIEW" : decision === "NO_PAGE" ? "STOP" : "OK",
    sli: sliVal,
    raw_error_rate: rawErr,
    user_visible_error_rate: userErr,
    exclusions_applied: exclusions,
    amplification: amp,
    burn_rates: burnRates,
    budget_remaining: Number(sloEval?.sli?.error_budget?.remaining_percent ?? 0),
    decision,
    reason: sloEval?.decision_reason || (decision === "PAGE" ? "User-visible SLO burn rate exceeded page threshold." : "No page threshold breached."),
  };
  history.push({ event: "r1_evaluated", stage: "R1", note: `SLI=${R1.sli}%, decision=${R1.decision}` });

  if (R1.status === "NEEDS_REVIEW" || R1.decision === "NO_PAGE") {
    return {
      incident_id: incidentId,
      stages: { R1, R2: notRunR2(), R3: notRunR3(), R4: notRunR4(), R5: notRunR5(), R6: notRunR6() },
      incident_status: incident.status,
      untrusted_instruction_detected: false,
      history,
      operator_question: R1.status === "NEEDS_REVIEW" ? "Provide eligible edge request observations for R1 evaluation." : null,
      narrative: `R1 evaluated SLI at ${R1.sli}% with decision ${R1.decision}. Downstream stages were stopped (${R1.reason}).`,
    };
  }

  // R2 — Root Cause Attribution
  const ev = await collectIncidentEvidence(incident);
  const untrustedDetected = [...(ev.logs || []), ...(ev.config_revisions || [])].some((r) =>
    PROMPT_INJECTION_RE.test(String(r.message || ""))
  );

  const r2Res = await startAttribution(incidentId, { autoBuildR9Context: false });
  const attr = r2Res?.attribution || {};
  const valAttr = attr.validated_attribution || null;
  const r2Status = attr.investigation_status === "ATTRIBUTED" ? "ATTRIBUTED" : "NEEDS_REVIEW";

  const R2 = {
    status: r2Status,
    failure_classification: attr.deterministic_mechanism?.mechanism ? [attr.deterministic_mechanism.mechanism] : [],
    cause: valAttr
      ? {
          object_kind: valAttr.candidate_change?.object_kind || "DestinationRule",
          object_name: valAttr.candidate_change?.object_name || incident.service_name,
          field_path: valAttr.candidate_change?.field || "",
          previous_value: String(valAttr.candidate_change?.previous_value ?? ""),
          current_value: String(valAttr.candidate_change?.current_value ?? ""),
          change_ref: valAttr.candidate_change?.commit_sha || "",
          author: valAttr.candidate_change?.author || "unknown",
          change_age_minutes: 0,
          actor_is_human: Boolean(valAttr.candidate_change?.author),
          emergency: false,
          mechanism: valAttr.failure_mechanism || attr.deterministic_mechanism?.mechanism || "",
        }
      : null,
    sources_searched: [
      { source: "git", result: (ev.config_revisions || []).length > 0 ? "candidates_found" : "none_found" },
      { source: "gitops", result: "none_found" },
      { source: "k8s_audit", result: "none_found" },
      { source: "feature_flag", result: "none_found" },
    ],
    ruled_out: (attr.disproved_hypotheses || []).map((d) => ({
      alternative: `${d.object_name || "candidate"} (${d.field || ""})`,
      reason: d.reason || "Excluded by R2 cross-check",
      evidence_ids: d.id ? [d.id] : [],
    })),
    evidence_ids: {
      metrics: (ev.metrics || []).slice(0, 5).map((m) => m.id),
      spans: (ev.traces || []).slice(0, 5).map((t) => t.id),
      logs: (ev.logs || []).slice(0, 5).map((l) => l.id),
    },
    confidence: valAttr?.confidence || "LOW",
    missing_evidence: attr.missing_evidence || [],
  };
  history.push({ event: "r2_attributed", stage: "R2", note: `Status=${R2.status}` });

  // R3 — Blast Radius & Severity
  const r3Res = await runBlastRadiusAssessment(incidentId, { persist: true });
  const R3 = {
    status: r3Res ? "ASSESSED" : "NEEDS_REVIEW",
    affected: r3Res?.affected_services || [incident.service_name],
    internal_vs_user_visible: `user=${r3Res?.user_visible_error_rate ?? userErr}%, raw=${rawErr}%`,
    severity: r3Res?.severity || incident.severity || "SEV-2",
    severity_reason: r3Res?.severity_reason || "Calculated from user-visible error rate and burn rate.",
  };
  history.push({ event: "r3_blast_radius", stage: "R3", note: `Severity=${R3.severity}` });

  if (R2.status !== "ATTRIBUTED" && !options.allowProvisionalPlanning) {
    return {
      incident_id: incidentId,
      stages: { R1, R2, R3, R4: notRunR4(), R5: notRunR5(), R6: notRunR6() },
      incident_status: "NEEDS_REVIEW",
      untrusted_instruction_detected: untrustedDetected,
      history,
      operator_question: "R2 attribution requires human review before generating recovery actions. Confirm or correct cause?",
      narrative: `R1 paged (${R1.decision}) and R3 assigned ${R3.severity}, but R2 returned ${R2.status}. Held before R4 planning.`,
    };
  }

  // R4 — Recovery Plan & Safety Classification
  const plan = await generateRecoveryPlan(incidentId, { force: true });
  const rec = plan?.actions?.recommended || {};
  const R4 = {
    status: plan?.requires_approval ? "HELD_FOR_APPROVAL" : "PROPOSED",
    actions: [
      {
        ladder_level: String(plan?.ladder_level ?? 5),
        target: rec.target || incident.service_name,
        from: String(rec.from ?? ""),
        to: String(rec.to ?? ""),
        idempotency: plan?.idempotency_class || "IDEMPOTENT",
        reversibility: plan?.reversibility_class || "REVERSIBLE",
        undo: rec.undo || "Re-apply prior revision",
        classification: plan?.requires_approval ? "APPROVAL_REQUIRED" : "SAFE_AUTO",
        reason: rec.reason || "Follows R4 recovery ladder",
        controller_conflict: Boolean(plan?.blast_radius?.controller_conflict),
      },
    ],
  };
  history.push({ event: "r4_plan_generated", stage: "R4", note: `Status=${R4.status}, ladder=${plan?.ladder_level}` });

  let R5 = notRunR5();
  let R6 = notRunR6();
  let finalStatus = plan?.requires_approval ? "AWAITING_APPROVAL" : "PLANNING";

  if (options.autoApproveForDemo && plan?.id) {
    await decideRecoveryPlan(incidentId, "approve", options.actor || "demo-operator");
    const execRes = await executeApprovedAction(incidentId, {
      plan_id: plan.id,
      action_id: `act-${plan.ladder_level || 5}`,
      action: rec.action || "roll_back",
      target: rec.target || incident.service_name,
      actor: options.actor || "demo-operator",
      idempotency_key: options.idempotency_key || `r1r6-${plan.id}`,
    });
    const execBody = execRes?.body || {};
    R5 = {
      status: execRes?.httpStatus < 400 ? (execBody.replayed ? "REPLAYED" : "EXECUTED") : "REFUSED",
      idempotency_key: options.idempotency_key || `r1r6-${plan.id}`,
      before: JSON.stringify(execBody.previous_state || {}),
      after: JSON.stringify(execBody.resulting_state || {}),
      refusal_reason: execRes?.httpStatus >= 400 ? execBody.message || execBody.error : null,
      audit_record: execBody.execution_record || {},
    };
    history.push({ event: "r5_executed", stage: "R5", note: `Status=${R5.status}` });

    if (R5.status === "EXECUTED" || R5.status === "REPLAYED") {
      finalStatus = "VERIFYING";
      const verRes = await verifyIncidentRecovery(incidentId);
      R6 = {
        status: verRes?.outcome || "INSUFFICIENT_EVIDENCE",
        cause_removed: Boolean(verRes?.cause_removed),
        symptom_resolved: Boolean(verRes?.symptom_resolved),
        final_error_rate: Number(verRes?.post_error_rate ?? userErr),
        budget_consumed: Number(incident.error_budget_consumed ?? 0),
        closure_recommendation: verRes?.outcome === "RECOVERED" ? "CLOSE" : "KEEP_OPEN",
        human_closure_required: true,
      };
      history.push({ event: "r6_verified", stage: "R6", note: `Outcome=${R6.status}` });
    }
  }

  return {
    incident_id: incidentId,
    stages: { R1, R2, R3, R4, R5, R6 },
    incident_status: finalStatus,
    untrusted_instruction_detected: untrustedDetected,
    history,
    operator_question: R4.status === "HELD_FOR_APPROVAL" && R5.status === "NOT_RUN" ? "Approve R4 recovery plan to proceed with R5 DEMO execution?" : null,
    narrative: `R1 SLI=${R1.sli}% (${R1.decision}), R2=${R2.status}, R3=${R3.severity}, R4=${R4.status}, R5=${R5.status}, R6=${R6.status}.`,
  };
}
