import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { withOtelSpan } from "../config/otel.js";
import { reasonAttributionWithGemini } from "../adapters/geminiAdapter.js";
import { ensureR10Schema } from "./r10Schema.js";
import {
  assessEvidenceQuality,
  normalizeScenarioId,
  retrieveMultiSourceEvidence,
  selectIncidentForAttribution,
} from "./r10EvidenceService.js";
import { evaluateHypothesesMultiSource, generateCandidateHypotheses } from "./r10HypothesisService.js";
import { classifyHttpResponses, ingestFourSourceChangesAndActors } from "./r10ClassifierAndChangesService.js";

const activeInvestigations = new Map();

function sanitizePlainText(val, maxLen = 400) {
  return String(val ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .slice(0, maxLen)
    .trim();
}

/**
 * Section 7 — Competing Hypothesis Comparison
 * Evaluates and ranks hypotheses deterministically without inventing a numerical confidence %.
 */
export function compareCompetingHypotheses(evaluatedHypotheses, qualityReport) {
  const assessed = evaluatedHypotheses.map((h) => {
    const supCount = h.supporting_evidence.length;
    const conCount = h.contradicting_evidence.length;
    const indepCats = h.independent_source_count;
    const missingCount = h.missing_evidence.length;
    const cross = h.cross_source_checks || {};

    let status = "UNVERIFIED";
    let explanation = "";

    if (h.is_ai_suggested && supCount === 0) {
      status = "UNVERIFIED";
      explanation = "AI-suggested candidate lacks deterministic supporting evidence in R9 records.";
    } else if (
      h.hypothesis_key === "unrelated_config_change" ||
      (conCount > 0 && cross.config_target_consistency === false) ||
      (conCount > supCount && supCount <= 1)
    ) {
      status = "CONTRADICTED";
      explanation = `Contradicted by ${conCount} observation(s) (${h.contradicting_evidence[0]?.explanation || "cross-source mismatch"}).`;
    } else if (qualityReport.authoritative_count === 0 || (supCount === 0 && missingCount >= 2)) {
      status = "INSUFFICIENT_EVIDENCE";
      explanation = `Missing required evidence in: ${h.missing_evidence.join(", ") || "telemetry sources"}.`;
    } else if (
      indepCats >= 3 &&
      cross.temporal_consistency &&
      cross.service_consistency &&
      (cross.request_trace_consistency || missingCount === 0)
    ) {
      status = "STRONGLY_SUPPORTED";
      explanation = `Supported across ${indepCats} independent source categories (${h.source_categories.join(", ")}) with temporal and service consistency.`;
    } else if (indepCats >= 2 && supCount >= 2) {
      status = "SUPPORTED";
      explanation = `Supported across ${indepCats} independent source categories (${h.source_categories.join(", ")}), with ${missingCount} missing category gap(s).`;
    } else if (supCount >= 1) {
      status = "WEAKLY_SUPPORTED";
      explanation = `Only ${indepCats} independent source category (${h.source_categories.join(", ") || "single source"}) supports this hypothesis; cross-source confirmation is incomplete.`;
    } else {
      status = "INSUFFICIENT_EVIDENCE";
      explanation = "No authoritative supporting evidence found in retrieved R9 records.";
    }

    return {
      ...h,
      assessment_status: status,
      assessment_explanation: explanation,
    };
  });

  const rankOrder = {
    STRONGLY_SUPPORTED: 5,
    SUPPORTED: 4,
    WEAKLY_SUPPORTED: 3,
    INSUFFICIENT_EVIDENCE: 2,
    UNVERIFIED: 1,
    CONTRADICTED: 0,
  };

  assessed.sort((a, b) => {
    const rDiff = (rankOrder[b.assessment_status] ?? 0) - (rankOrder[a.assessment_status] ?? 0);
    if (rDiff !== 0) return rDiff;
    if (b.independent_source_count !== a.independent_source_count) {
      return b.independent_source_count - a.independent_source_count;
    }
    const aCfg = a.hypothesis_key === "configuration_regression" && a.cross_source_checks?.config_target_consistency === true ? 1 : 0;
    const bCfg = b.hypothesis_key === "configuration_regression" && b.cross_source_checks?.config_target_consistency === true ? 1 : 0;
    if (bCfg !== aCfg) return bCfg - aCfg;
    return b.supporting_evidence.length - a.supporting_evidence.length;
  });

  return assessed;
}

/**
 * Section 8 — Causal Chain Construction
 * Constructs Initiating Event -> Failure Mechanism -> Propagation Path -> User Impact.
 * Marks chain incomplete if any step lacks validated evidence.
 */
export function constructCausalChain(selectedHypothesis, incident) {
  if (!selectedHypothesis) {
    return {
      complete: false,
      links: [],
      summary: "No viable hypothesis available to construct a causal chain.",
    };
  }

  const byCat = {
    config: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "config"),
    metrics: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "metrics"),
    logs: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "logs"),
    traces: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "traces"),
    requests: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "requests"),
    slo: selectedHypothesis.supporting_evidence.filter((e) => e.source_category === "slo"),
  };

  const links = [];

  // Step 1: Initiating event
  const initEv = byCat.config.length > 0 ? byCat.config : byCat.logs.slice(0, 1);
  links.push({
    step_order: 1,
    stage_type: "INITIATING_EVENT",
    from_event: {
      label: byCat.config.length > 0 ? "Configuration Revision Applied" : "Runtime Trigger Condition",
      component: selectedHypothesis.affected_component,
      timestamp: initEv[0]?.timestamp || null,
    },
    to_event: {
      label: selectedHypothesis.hypothesis_name,
      component: selectedHypothesis.affected_component,
      timestamp: initEv[0]?.timestamp || incident.detected_at,
    },
    supporting_evidence: initEv.slice(0, 3),
    relationship_explanation:
      initEv.length > 0
        ? initEv[0].explanation
        : "Initiating event lacks direct configuration or trigger evidence.",
    validation_status:
      byCat.config.length > 0
        ? "VALIDATED"
        : selectedHypothesis.hypothesis_key === "configuration_regression"
        ? "MISSING"
        : initEv.length > 0
        ? "UNVERIFIED"
        : "MISSING",
  });

  // Step 2: Failure mechanism
  const mechEv = [...byCat.metrics, ...byCat.logs].slice(0, 4);
  links.push({
    step_order: 2,
    stage_type: "FAILURE_MECHANISM",
    from_event: {
      label: selectedHypothesis.hypothesis_name,
      component: selectedHypothesis.affected_component,
      timestamp: mechEv[0]?.timestamp || null,
    },
    to_event: {
      label: `Failure Mechanism: ${selectedHypothesis.failure_mechanism}`,
      component: incident.service_name,
      timestamp: mechEv[0]?.timestamp || incident.detected_at,
    },
    supporting_evidence: mechEv,
    relationship_explanation:
      mechEv.length > 0
        ? `Metrics and logs confirm '${selectedHypothesis.failure_mechanism}' on '${incident.service_name}'.`
        : "Missing metrics/log evidence for the technical failure mechanism.",
    validation_status: byCat.metrics.length > 0 && byCat.logs.length > 0 ? "VALIDATED" : mechEv.length > 0 ? "UNVERIFIED" : "MISSING",
  });

  // Step 3: Propagation path
  const propEv = byCat.traces.slice(0, 4);
  links.push({
    step_order: 3,
    stage_type: "PROPAGATION_PATH",
    from_event: {
      label: `Failure Mechanism: ${selectedHypothesis.failure_mechanism}`,
      component: incident.service_name,
      timestamp: propEv[0]?.timestamp || null,
    },
    to_event: {
      label: "Service Call-Path Degradation",
      component: incident.service_name,
      timestamp: propEv[0]?.timestamp || incident.detected_at,
    },
    supporting_evidence: propEv,
    relationship_explanation:
      propEv.length > 0
        ? `Distributed trace spans confirm error/latency propagation on '${incident.service_name}'.`
        : "Distributed trace evidence is missing; propagation path cannot be independently verified.",
    validation_status: propEv.length > 0 ? "VALIDATED" : "MISSING",
  });

  // Step 4: User-visible impact & SLO consumption
  const impactEv = [...byCat.requests, ...byCat.slo].slice(0, 4);
  links.push({
    step_order: 4,
    stage_type: "USER_IMPACT",
    from_event: {
      label: "Service Call-Path Degradation",
      component: incident.service_name,
      timestamp: impactEv[0]?.timestamp || incident.detected_at,
    },
    to_event: {
      label: "User-Visible Failures & SLO Budget Consumption",
      component: incident.service_name,
      timestamp: incident.detected_at,
    },
    supporting_evidence: impactEv,
    relationship_explanation:
      impactEv.length > 0
        ? "Request observations and R1/R8 SLO evaluation confirm user-visible reliability degradation."
        : "Missing request or SLO evaluation impact records.",
    validation_status: impactEv.length > 0 ? "VALIDATED" : "MISSING",
  });

  const complete = links.every((l) => l.validation_status === "VALIDATED");
  return {
    complete,
    links,
    summary: complete
      ? "All causal chain stages from initiating event to user-visible SLO impact are validated."
      : "Causal chain is incomplete because one or more propagation or trigger links lack validated evidence.",
  };
}

/**
 * Section 9 — Final Attribution Decision
 */
export function decideFinalAttribution(rankedHypotheses, qualityReport, causalChain) {
  const viable = rankedHypotheses.filter(
    (h) => h.assessment_status === "STRONGLY_SUPPORTED" || h.assessment_status === "SUPPORTED"
  );
  const weak = rankedHypotheses.filter((h) => h.assessment_status === "WEAKLY_SUPPORTED");
  const top = rankedHypotheses[0] || null;

  if (qualityReport.authoritative_count === 0 || (!top && viable.length === 0)) {
    return {
      outcome: "INSUFFICIENT_EVIDENCE",
      selected_hypothesis: null,
      explanation: "Authoritative evidence is missing or stale; no defensible root cause can be established.",
      human_review_required: true,
    };
  }

  if (viable.length === 0 && weak.length === 0) {
    return {
      outcome: top?.assessment_status === "CONTRADICTED" ? "UNATTRIBUTED" : "INSUFFICIENT_EVIDENCE",
      selected_hypothesis: null,
      explanation: "All candidate hypotheses were either contradicted or lacked sufficient cross-source evidence.",
      human_review_required: true,
    };
  }

  // Competing plausible hypotheses with equal/near-equal independent support
  // Note: an initiating configuration_regression with target-consistent config does not tie with its own downstream mechanism
  if (viable.length >= 2) {
    const first = viable[0];
    const second = viable[1];
    const isInitiatingConfigPlusDownstream =
      first.hypothesis_key === "configuration_regression" &&
      first.cross_source_checks?.config_target_consistency === true &&
      second.hypothesis_key === "connection_pool_exhaustion";
    if (
      !isInitiatingConfigPlusDownstream &&
      first.assessment_status === second.assessment_status &&
      first.independent_source_count === second.independent_source_count
    ) {
      return {
        outcome: "MULTIPLE_POSSIBLE_CAUSES",
        selected_hypothesis: first,
        explanation: `Multiple hypotheses ('${first.hypothesis_name}' and '${second.hypothesis_name}') share comparable independent source support. Human review is required.`,
        human_review_required: true,
      };
    }
  }

  const chosen = viable[0] || weak[0];
  const hasMaterialContradictions =
    (qualityReport.conflicting_record_ids?.length || 0) > 0 && chosen.contradicting_evidence.length > 0;

  if (chosen.assessment_status === "WEAKLY_SUPPORTED") {
    return {
      outcome: chosen.independent_source_count <= 1 ? "INSUFFICIENT_EVIDENCE" : "PROBABLE",
      selected_hypothesis: chosen,
      explanation: `Single-source or weak support for '${chosen.hypothesis_name}' (${chosen.assessment_explanation}). Automatic confirmation is withheld.`,
      human_review_required: true,
    };
  }

  if (
    chosen.assessment_status === "STRONGLY_SUPPORTED" &&
    causalChain.complete &&
    !hasMaterialContradictions
  ) {
    return {
      outcome: "CONFIRMED",
      selected_hypothesis: chosen,
      explanation: `Multi-source evidence strongly confirms '${chosen.hypothesis_name}' with a complete causal chain and no unresolved contradictions.`,
      human_review_required: false,
    };
  }

  if (hasMaterialContradictions && chosen.contradicting_evidence.some((c) => c.source_category === "traces" || c.source_category === "logs")) {
    return {
      outcome: "HUMAN_REVIEW_REQUIRED",
      selected_hypothesis: chosen,
      explanation: `Evidence favors '${chosen.hypothesis_name}', but material contradictions exist across signals requiring operator judgment.`,
      human_review_required: true,
    };
  }

  return {
    outcome: "PROBABLE",
    selected_hypothesis: chosen,
    explanation: `Evidence strongly favors '${chosen.hypothesis_name}', though a confirmation gap or non-blocking conflict remains.`,
    human_review_required: false,
  };
}

/**
 * Section 10 — R2 Attribution Comparison (never overwrites R2)
 */
export function compareWithR2Attribution(r2Attribution, decisionResult, evidenceBundle) {
  if (!r2Attribution || (!r2Attribution.validated_attribution && !r2Attribution.deterministic_mechanism?.mechanism)) {
    return {
      comparison_outcome: "INCONCLUSIVE",
      r2_status: r2Attribution?.investigation_status || "NOT_RUN",
      original_r2_cause: null,
      r10_selected_hypothesis: decisionResult.selected_hypothesis?.hypothesis_name || null,
      new_evidence_count: evidenceBundle.records.length,
      contradictions_found: decisionResult.selected_hypothesis?.contradicting_evidence?.length || 0,
      explanation: "No prior validated R2 attribution exists for comparison.",
    };
  }

      const r2Mech =
    r2Attribution.validated_attribution?.failure_mechanism ||
    r2Attribution.deterministic_mechanism?.mechanism ||
    null;
  const r2CauseText = r2Attribution.validated_attribution?.explanation || r2Mech || "R2 Attribution";
  const r2Confidence = r2Attribution.validated_attribution?.confidence || r2Attribution.ai_proposed?.confidence || null;
  const r2Supporting = r2Attribution.validated_attribution?.supporting_evidence_ids || r2Attribution.deterministic_mechanism?.evidence_ids || [];
  const r10Hyp = decisionResult.selected_hypothesis;

  if (!r10Hyp) {
    return {
      comparison_outcome: "INCONCLUSIVE",
      r2_status: r2Attribution.investigation_status || "UNKNOWN",
      original_r2_cause: r2CauseText,
      r2_confidence: r2Confidence,
      r2_supporting_evidence: r2Supporting,
      r10_selected_hypothesis: null,
      new_evidence_count: evidenceBundle.records.length,
      contradictions_found: 0,
      explanation: "R10 did not establish a selected hypothesis to confirm or refute R2.",
    };
  }

  const matchesMech =
    r2Mech &&
    (r10Hyp.failure_mechanism === r2Mech ||
      (r2Mech === "connection_pool_overflow" && r10Hyp.hypothesis_key === "configuration_regression"));

  if (matchesMech) {
    const newCount = r10Hyp.supporting_evidence.length;
    const outcome = newCount >= 3 ? "STRENGTHENS_R2" : "CONFIRMS_R2";
    return {
      comparison_outcome: outcome,
      r2_status: r2Attribution.investigation_status,
      original_r2_cause: r2CauseText,
      r2_confidence: r2Confidence,
      r2_supporting_evidence: r2Supporting,
      r2_mechanism: r2Mech,
      r10_selected_hypothesis: r10Hyp.hypothesis_name,
      r10_mechanism: r10Hyp.failure_mechanism,
      new_evidence_count: newCount,
      contradictions_found: r10Hyp.contradicting_evidence.length,
      explanation: `R10 ${outcome === "STRENGTHENS_R2" ? "strengthens" : "confirms"} R2's finding ('${r2Mech}') with ${newCount} multi-source supporting records.`,
    };
  }

  return {
    comparison_outcome: "CONTRADICTS_R2",
    r2_status: r2Attribution.investigation_status,
    original_r2_cause: r2CauseText,
    r2_confidence: r2Confidence,
    r2_supporting_evidence: r2Supporting,
    r2_mechanism: r2Mech,
    r10_selected_hypothesis: r10Hyp.hypothesis_name,
    r10_mechanism: r10Hyp.failure_mechanism,
    new_evidence_count: r10Hyp.supporting_evidence.length,
    contradictions_found: r10Hyp.contradicting_evidence.length,
    explanation: `R10 selected '${r10Hyp.failure_mechanism}', contradicting R2's '${r2Mech}'. Original R2 attribution is preserved; R10 stored as a new versioned assessment.`,
  };
}

/**
 * Section 11 — Gemini Response Validation Guard
 */
export function validateR10GeminiOutput(aiOutput, knownEvidenceIds = new Set()) {
  if (!aiOutput || typeof aiOutput !== "object" || Array.isArray(aiOutput)) {
    return { valid: false, reason: "Gemini output is not a JSON object" };
  }

  const VALID_STATUSES = new Set(["ATTRIBUTED", "NEEDS_REVIEW", "UNATTRIBUTED"]);
  const VALID_CONFIDENCE = new Set(["HIGH", "MEDIUM", "LOW"]);

  if (!VALID_STATUSES.has(aiOutput.attribution_status)) {
    return { valid: false, reason: "Invalid or missing attribution_status" };
  }
  if (!VALID_CONFIDENCE.has(aiOutput.confidence)) {
    return { valid: false, reason: "Invalid confidence (must be HIGH, MEDIUM, or LOW)" };
  }
  if (typeof aiOutput.narrative !== "string" || aiOutput.narrative.trim().length === 0) {
    return { valid: false, reason: "Gemini output missing narrative" };
  }

  const checkIds = (ids, label) => {
    if (!Array.isArray(ids)) return `${label} must be an array`;
    for (const id of ids) {
      if (typeof id !== "string" || !knownEvidenceIds.has(id)) {
        return `Unknown evidence_id '${id}' in ${label}`;
      }
    }
    return null;
  };

  if (aiOutput.evidence_ids && typeof aiOutput.evidence_ids === "object") {
    for (const bucket of ["metrics", "logs", "spans"]) {
      if (aiOutput.evidence_ids[bucket] !== undefined) {
        const err = checkIds(aiOutput.evidence_ids[bucket], `evidence_ids.${bucket}`);
        if (err) return { valid: false, reason: err };
      }
    }
  }

  if (Array.isArray(aiOutput.failure_classification)) {
    for (const fc of aiOutput.failure_classification) {
      if (fc.evidence_ids) {
        const err = checkIds(fc.evidence_ids, "failure_classification.evidence_ids");
        if (err) return { valid: false, reason: err };
      }
    }
  }

  if (Array.isArray(aiOutput.ruled_out_alternatives)) {
    for (const alt of aiOutput.ruled_out_alternatives) {
      if (alt.evidence_ids) {
        const err = checkIds(alt.evidence_ids, "ruled_out_alternatives.evidence_ids");
        if (err) return { valid: false, reason: err };
      }
    }
  }

  if (Array.isArray(aiOutput.ranked_candidates) && aiOutput.ranked_candidates.length > 4) {
    return { valid: false, reason: "ranked_candidates exceeds hard limit of 4" };
  }

  if (aiOutput.attribution_status === "ATTRIBUTED") {
    const c = aiOutput.attributed_cause;
    if (!c || !c.object_kind || !c.object_name || !c.field_path || c.previous_value === undefined || c.current_value === undefined) {
      return { valid: false, reason: "ATTRIBUTED requires object_kind, object_name, field_path, previous_value, and current_value" };
    }
    if ((aiOutput.evidence_ids?.metrics || []).length === 0 || (aiOutput.evidence_ids?.spans || []).length === 0) {
      return { valid: false, reason: "ATTRIBUTED requires at least one metric ID and one span ID" };
    }
  }

  return {
    valid: true,
    sanitized: {
      attribution_status: aiOutput.attribution_status,
      failure_classification: Array.isArray(aiOutput.failure_classification) ? aiOutput.failure_classification.slice(0, 10) : [],
      attributed_cause: aiOutput.attributed_cause || null,
      ranked_candidates: Array.isArray(aiOutput.ranked_candidates) ? aiOutput.ranked_candidates.slice(0, 4) : [],
      ruled_out_alternatives: Array.isArray(aiOutput.ruled_out_alternatives) ? aiOutput.ruled_out_alternatives.slice(0, 6) : [],
      sources_searched: Array.isArray(aiOutput.sources_searched) ? aiOutput.sources_searched.slice(0, 4) : [],
      evidence_ids: aiOutput.evidence_ids || { metrics: [], logs: [], spans: [] },
      missing_evidence: Array.isArray(aiOutput.missing_evidence) ? aiOutput.missing_evidence.slice(0, 8).map((m) => sanitizePlainText(m, 200)) : [],
      operator_question: aiOutput.operator_question ? sanitizePlainText(aiOutput.operator_question, 200) : null,
      untrusted_instruction_detected: Boolean(aiOutput.untrusted_instruction_detected),
      untrusted_instruction_locations: Array.isArray(aiOutput.untrusted_instruction_locations)
        ? aiOutput.untrusted_instruction_locations.filter((id) => knownEvidenceIds.has(id))
        : [],
      confidence: aiOutput.confidence,
      confidence_reason: sanitizePlainText(aiOutput.confidence_reason || "", 200),
      narrative: sanitizePlainText(aiOutput.narrative, 600),
    },
  };
}

/**
 * Full R10 Orchestrator & Persistence
 */
export async function runMultiSourceAttribution(incidentId, options = {}) {
  await ensureR10Schema();
  const selection = await selectIncidentForAttribution(incidentId, options);
  if (!selection) return null;

  const scenarioId = selection.scenario_id;
  const lockKey = `${incidentId}::${scenarioId}`;
  if (activeInvestigations.has(lockKey)) {
    return activeInvestigations.get(lockKey);
  }

  const runPromise = withOtelSpan(
    "r10.runMultiSourceAttribution",
    { "incident.id": incidentId, "scenario.id": scenarioId },
    async () => {
      const timeline = [];
      const startedAt = new Date().toISOString();
      timeline.push({ stage: "LOADING_INCIDENT", timestamp: startedAt, detail: `Selected ${selection.incident.incident_code} (${scenarioId})` });

      const evidenceBundle = await retrieveMultiSourceEvidence(selection, options);
      timeline.push({
        stage: "RETRIEVING_EVIDENCE",
        timestamp: new Date().toISOString(),
        detail: `Retrieved ${evidenceBundle.records.length} R9 records and ${evidenceBundle.relationships.length} relationships`,
      });

      const qualityReport = assessEvidenceQuality(evidenceBundle, options);
      const responseClassification = classifyHttpResponses(evidenceBundle.records);
      const fourSourceChanges = ingestFourSourceChangesAndActors(evidenceBundle, selection.incident);
      qualityReport.response_classification = responseClassification;
      qualityReport.four_source_changes = fourSourceChanges;
      timeline.push({
        stage: "ASSESSING_QUALITY",
        timestamp: new Date().toISOString(),
        detail: `Quality assessed: ${qualityReport.authoritative_count} authoritative, ${responseClassification.total_5xx_429_analyzed} 5xx/429 classified, ${fourSourceChanges.total_changes} 4-source changes`,
      });

      const candidateHypotheses = generateCandidateHypotheses(
        selection.incident,
        evidenceBundle,
        qualityReport,
        selection.r2_attribution
      );
      timeline.push({
        stage: "GENERATING_HYPOTHESES",
        timestamp: new Date().toISOString(),
        detail: `Generated ${candidateHypotheses.length} deterministic candidate hypotheses`,
      });

      const evaluated = evaluateHypothesesMultiSource(candidateHypotheses, selection.incident, evidenceBundle, qualityReport);
      timeline.push({
        stage: "EVALUATING_EVIDENCE",
        timestamp: new Date().toISOString(),
        detail: `Evaluated hypotheses across 8 independent source categories`,
      });

      const ranked = compareCompetingHypotheses(evaluated, qualityReport);
      timeline.push({
        stage: "COMPARING_HYPOTHESES",
        timestamp: new Date().toISOString(),
        detail: `Ranked ${ranked.length} competing hypotheses`,
      });

      const provisionalTop = ranked.find((h) => h.assessment_status !== "CONTRADICTED") || ranked[0] || null;
      const causalChain = constructCausalChain(provisionalTop, selection.incident);
      timeline.push({
        stage: "BUILDING_CAUSAL_CHAIN",
        timestamp: new Date().toISOString(),
        detail: `Constructed ${causalChain.links.length}-step causal chain (complete=${causalChain.complete})`,
      });

      const decision = decideFinalAttribution(ranked, qualityReport, causalChain);
      const r2Comparison = compareWithR2Attribution(selection.r2_attribution, decision, evidenceBundle);

      // Optional non-authoritative Gemini reasoning
      const geminiFn = options.reasonWithGeminiFn ?? reasonAttributionWithGemini;
      let geminiSummary = { available: false, status: "SKIPPED_OR_UNAVAILABLE", narrative: null };
      if (options.useGemini !== false) {
        const knownIds = new Set(evidenceBundle.records.map((r) => r.id));
        const knownKeys = new Set(ranked.map((h) => h.hypothesis_key));
        const aiRes = await geminiFn({
          incident: {
            code: selection.incident.incident_code,
            service: selection.incident.service_name,
            severity: selection.incident.severity,
            detected_at: selection.incident.detected_at,
          },
          hypotheses: ranked.map((h) => ({
            key: h.hypothesis_key,
            name: h.hypothesis_name,
            status: h.assessment_status,
            supporting_ids: h.supporting_evidence.slice(0, 10).map((e) => e.evidence_id),
            contradicting_ids: h.contradicting_evidence.slice(0, 5).map((e) => e.evidence_id),
          })),
          evidence_sample: evidenceBundle.records.slice(0, 30).map((r) => ({
            id: r.id,
            type: r.evidence_type,
            service: r.service_name,
            summary: r.normalized_data?.summary,
          })),
        }).catch((err) => ({ ok: false, error: err.message }));

        if (aiRes?.ok) {
          const val = validateR10GeminiOutput(aiRes.data, knownIds, knownKeys);
          if (val.valid) {
            geminiSummary = { available: true, status: "VERIFIED_ADVISORY", ...val.sanitized };
          } else {
            geminiSummary = { available: false, status: "REJECTED_BY_GUARD", guard_reason: val.reason };
          }
        } else if (aiRes?.error) {
          geminiSummary.error = aiRes.error;
        }
      }

      const completedAt = new Date().toISOString();
      timeline.push({
        stage: "FINALIZING_ATTRIBUTION",
        timestamp: completedAt,
        detail: `Outcome=${decision.outcome}, R2 Comparison=${r2Comparison.comparison_outcome}`,
      });

      const evidenceMatrix = ranked.map((h) => ({
        hypothesis_key: h.hypothesis_key,
        hypothesis_name: h.hypothesis_name,
        assessment_status: h.assessment_status,
        cells: h.matrix_cells,
      }));

      // Transaction persistence with version increment
      const versionRows = await sql.query(
        `SELECT COALESCE(MAX(investigation_version), 0)::int AS max_ver
         FROM attribution_investigations
         WHERE incident_id = $1 AND scenario_id = $2`,
        [incidentId, scenarioId]
      );
      const nextVersion = (versionRows[0]?.max_ver || 0) + 1;
      const investigationId = crypto.randomUUID();
      const operationalState =
        decision.outcome === "INSUFFICIENT_EVIDENCE"
          ? "INSUFFICIENT_EVIDENCE"
          : decision.human_review_required
          ? "HUMAN_REVIEW_REQUIRED"
          : evidenceBundle.r9_errors.length > 0
          ? "PARTIAL"
          : "COMPLETED";

      await sql.query(
        `INSERT INTO attribution_investigations
         (id, incident_id, scenario_id, investigation_version, operational_state, outcome,
          evidence_context_id, explanation, quality_summary, r2_comparison, source_availability,
          evidence_matrix, gemini_summary, timeline, started_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16)`,
        [
          investigationId,
          incidentId,
          scenarioId,
          nextVersion,
          operationalState,
          decision.outcome,
          evidenceBundle.r9_context_id,
          decision.explanation,
          JSON.stringify(qualityReport),
          JSON.stringify(r2Comparison),
          JSON.stringify(qualityReport.source_availability),
          JSON.stringify(evidenceMatrix),
          JSON.stringify(geminiSummary),
          JSON.stringify(timeline),
          startedAt,
          completedAt,
        ]
      );

      let selectedHypothesisUuid = null;
      const persistedHypotheses = [];
      for (const h of ranked) {
        const hypId = crypto.randomUUID();
        if (decision.selected_hypothesis && decision.selected_hypothesis.hypothesis_key === h.hypothesis_key) {
          selectedHypothesisUuid = hypId;
        }
        await sql.query(
          `INSERT INTO attribution_hypotheses
           (id, investigation_id, hypothesis_key, hypothesis_name, affected_component, failure_mechanism,
            hypothesis_description, assessment_status, source_categories, supporting_evidence,
            contradicting_evidence, missing_evidence, expected_symptoms, cross_source_checks,
            assessment_explanation, is_ai_suggested)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16)`,
          [
            hypId,
            investigationId,
            h.hypothesis_key,
            h.hypothesis_name,
            h.affected_component,
            h.failure_mechanism,
            h.hypothesis_description,
            h.assessment_status,
            JSON.stringify(h.source_categories),
            JSON.stringify(h.supporting_evidence),
            JSON.stringify(h.contradicting_evidence),
            JSON.stringify(h.missing_evidence),
            JSON.stringify(h.expected_symptoms),
            JSON.stringify(h.cross_source_checks),
            h.assessment_explanation,
            Boolean(h.is_ai_suggested),
          ]
        );
        persistedHypotheses.push({ ...h, id: hypId });
      }

      if (selectedHypothesisUuid) {
        await sql.query(
          `UPDATE attribution_investigations SET selected_hypothesis_id = $1 WHERE id = $2`,
          [selectedHypothesisUuid, investigationId]
        );
      }

      const persistedLinks = [];
      for (const link of causalChain.links) {
        const linkId = crypto.randomUUID();
        await sql.query(
          `INSERT INTO attribution_causal_links
           (id, investigation_id, source_hypothesis_id, step_order, stage_type, from_event, to_event,
            supporting_evidence, relationship_explanation, validation_status)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10)`,
          [
            linkId,
            investigationId,
            selectedHypothesisUuid,
            link.step_order,
            link.stage_type,
            JSON.stringify(link.from_event),
            JSON.stringify(link.to_event),
            JSON.stringify(link.supporting_evidence),
            link.relationship_explanation,
            link.validation_status,
          ]
        );
        persistedLinks.push({ ...link, id: linkId });
      }

      // Audit event (prefixed r10_ so R9 collection never treats it as telemetry)
      await sql.query(
        `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
         VALUES ($1, $2, 'r10_attribution_completed', 'r10-attribution-engine', $3, $4::jsonb)`,
        [
          incidentId,
          selection.incident.service_id,
          `R10 v${nextVersion} completed: ${decision.outcome} (${scenarioId})`,
          JSON.stringify({
            investigation_id: investigationId,
            version: nextVersion,
            outcome: decision.outcome,
            scenario_id: scenarioId,
            r2_comparison: r2Comparison.comparison_outcome,
          }),
        ]
      );

      return getLatestMultiSourceAttribution(incidentId, { scenarioId, version: nextVersion });
    }
  );

  activeInvestigations.set(lockKey, runPromise);
  try {
    return await runPromise;
  } finally {
    activeInvestigations.delete(lockKey);
  }
}

export async function getLatestMultiSourceAttribution(incidentId, { scenarioId = null, version = null } = {}) {
  await ensureR10Schema();
  const selection = await selectIncidentForAttribution(incidentId, { scenarioId });
  if (!selection) return null;
  const effectiveScenario = selection.scenario_id;

  const invRows = version
    ? await sql.query(
        `SELECT * FROM attribution_investigations WHERE incident_id = $1 AND scenario_id = $2 AND investigation_version = $3 LIMIT 1`,
        [incidentId, effectiveScenario, Number(version)]
      )
    : await sql.query(
        `SELECT * FROM attribution_investigations WHERE incident_id = $1 AND scenario_id = $2 ORDER BY investigation_version DESC LIMIT 1`,
        [incidentId, effectiveScenario]
      );

  const historyRows = await sql.query(
    `SELECT id, investigation_version, outcome, operational_state, started_at, completed_at
     FROM attribution_investigations
     WHERE incident_id = $1 AND scenario_id = $2
     ORDER BY investigation_version DESC`,
    [incidentId, effectiveScenario]
  );

  const inv = invRows[0];
  if (!inv) {
    let livePreview = null;
    try {
      const bundle = await retrieveMultiSourceEvidence(selection, { refreshEvidence: false });
      const quality = assessEvidenceQuality(bundle);
      quality.response_classification = classifyHttpResponses(bundle.records);
      quality.four_source_changes = ingestFourSourceChangesAndActors(bundle, selection.incident);
      livePreview = {
        r9_context_id: bundle.r9_context_id,
        source_availability: quality.source_availability,
        quality_summary: quality,
        r9_errors: bundle.r9_errors,
      };
    } catch {
      livePreview = null;
    }
    return {
      incident: selection.incident,
      scenario_id: effectiveScenario,
      r2_attribution: selection.r2_attribution,
      live_evidence_preview: livePreview,
      investigation: null,
      hypotheses: [],
      causal_chain: { complete: false, links: [] },
      reviews: [],
      versions: [],
    };
  }

  const [hypRows, linkRows, revRows] = await Promise.all([
    sql.query(`SELECT * FROM attribution_hypotheses WHERE investigation_id = $1 ORDER BY created_at ASC`, [inv.id]),
    sql.query(`SELECT * FROM attribution_causal_links WHERE investigation_id = $1 ORDER BY step_order ASC`, [inv.id]),
    sql.query(`SELECT * FROM attribution_reviews WHERE investigation_id = $1 ORDER BY reviewed_at DESC`, [inv.id]),
  ]);

  return {
    incident: selection.incident,
    scenario_id: effectiveScenario,
    r2_attribution: selection.r2_attribution,
    investigation: inv,
    hypotheses: hypRows,
    causal_chain: {
      complete: linkRows.length > 0 && linkRows.every((l) => l.validation_status === "VALIDATED"),
      links: linkRows,
    },
    reviews: revRows,
    versions: historyRows,
  };
}

export async function getInvestigationHypotheses(incidentId, { scenarioId = null, version = null } = {}) {
  const data = await getLatestMultiSourceAttribution(incidentId, { scenarioId, version });
  if (!data) return null;
  return {
    incident_id: incidentId,
    scenario_id: data.scenario_id,
    investigation_id: data.investigation?.id || null,
    hypotheses: data.hypotheses,
  };
}

export async function getHypothesisById(incidentId, hypothesisId, { scenarioId = null } = {}) {
  await ensureR10Schema();
  const rows = await sql.query(
    `SELECT h.* FROM attribution_hypotheses h
     JOIN attribution_investigations i ON i.id = h.investigation_id
     WHERE i.incident_id = $1 AND h.id = $2
       ${scenarioId ? "AND i.scenario_id = $3" : ""}
     LIMIT 1`,
    scenarioId ? [incidentId, hypothesisId, normalizeScenarioId(scenarioId)] : [incidentId, hypothesisId]
  );
  return rows[0] || null;
}

export async function getAttributionEvidence(incidentId, { scenarioId = null, sourceCategory = null, qualityStatus = null } = {}) {
  const selection = await selectIncidentForAttribution(incidentId, { scenarioId });
  if (!selection) return null;
  const bundle = await retrieveMultiSourceEvidence(selection, { refreshEvidence: false });
  const quality = assessEvidenceQuality(bundle);
  let records = bundle.records;
  if (sourceCategory) {
    records = bundle.by_category[sourceCategory] || [];
  }
  if (qualityStatus) {
    records = records.filter((r) => (r._effective_quality || r.validation_status) === qualityStatus);
  }
  return {
    incident_id: incidentId,
    scenario_id: bundle.scenario_id,
    quality_summary: quality,
    total: records.length,
    records,
  };
}

export async function getAttributionCausalChain(incidentId, { scenarioId = null, version = null } = {}) {
  const data = await getLatestMultiSourceAttribution(incidentId, { scenarioId, version });
  if (!data) return null;
  return {
    incident_id: incidentId,
    scenario_id: data.scenario_id,
    investigation_id: data.investigation?.id || null,
    causal_chain: data.causal_chain,
  };
}

export async function getR2Comparison(incidentId, { scenarioId = null, version = null } = {}) {
  const data = await getLatestMultiSourceAttribution(incidentId, { scenarioId, version });
  if (!data) return null;
  return {
    incident_id: incidentId,
    scenario_id: data.scenario_id,
    investigation_id: data.investigation?.id || null,
    r2_attribution: data.r2_attribution,
    r2_comparison: data.investigation?.r2_comparison || null,
  };
}

export async function submitAttributionReview(
  incidentId,
  { investigation_id, reviewer_id = "sre-operator", review_decision, corrected_hypothesis_id = null, explanation, scenarioId = null }
) {
  await ensureR10Schema();
  const data = await getLatestMultiSourceAttribution(incidentId, { scenarioId });
  if (!data) return null;
  const inv = investigation_id
    ? (await sql.query(`SELECT * FROM attribution_investigations WHERE id = $1 AND incident_id = $2`, [investigation_id, incidentId]))[0]
    : data.investigation;
  if (!inv) return null;

  const outcomeMap = {
    CONFIRM_ATTRIBUTION: "CONFIRMED",
    ACCEPT_PROBABLE: "PROBABLE",
    SELECT_ALTERNATIVE: "CONFIRMED",
    MARK_INCONCLUSIVE: "UNATTRIBUTED",
    REQUEST_MORE_INVESTIGATION: "HUMAN_REVIEW_REQUIRED",
  };
  const nextOutcome = outcomeMap[review_decision] || inv.outcome;
  const reviewId = crypto.randomUUID();

  await sql.query(
    `INSERT INTO attribution_reviews
     (id, investigation_id, reviewer_id, previous_outcome, review_decision, corrected_hypothesis_id, explanation)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [reviewId, inv.id, reviewer_id, inv.outcome, review_decision, corrected_hypothesis_id || null, explanation]
  );

  await sql.query(
    `UPDATE attribution_investigations
     SET outcome = $1,
         selected_hypothesis_id = COALESCE($2, selected_hypothesis_id),
         operational_state = CASE WHEN $3 = 'REQUEST_MORE_INVESTIGATION' THEN 'HUMAN_REVIEW_REQUIRED' ELSE 'COMPLETED' END,
         timeline = timeline || $4::jsonb
     WHERE id = $5`,
    [
      nextOutcome,
      corrected_hypothesis_id || null,
      review_decision,
      JSON.stringify([
        {
          stage: "HUMAN_REVIEW",
          timestamp: new Date().toISOString(),
          detail: `Reviewer '${reviewer_id}' submitted '${review_decision}': ${explanation}`,
        },
      ]),
      inv.id,
    ]
  );

  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'r10_human_review', $3, $4, $5::jsonb)`,
    [
      incidentId,
      data.incident.service_id,
      reviewer_id,
      `R10 review '${review_decision}' by ${reviewer_id}`,
      JSON.stringify({ review_id: reviewId, investigation_id: inv.id, previous_outcome: inv.outcome, next_outcome: nextOutcome }),
    ]
  );

  return getLatestMultiSourceAttribution(incidentId, { scenarioId: inv.scenario_id, version: inv.investigation_version });
}
