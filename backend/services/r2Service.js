import { sql } from "../config/neon.js";
import { analyzeWithGemini } from "../adapters/geminiAdapter.js";
import { getActiveOtelContext, withOtelSpan } from "../config/otel.js";
import { analyzeConfigCandidates, classifyFailureMechanism } from "./r2ClassifierService.js";
import { collectIncidentEvidence, getIncidentById } from "./r2EvidenceService.js";
import { validateAttribution } from "./r2ValidationService.js";
import { buildAndPersistEvidenceContext, getStoredEvidenceContext } from "./r9EvidenceContextService.js";

async function recordHistory(incidentId, serviceId, eventType, summary, metadata = {}) {
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, $3, 'r2-attribution-engine', $4, $5::jsonb)`,
    [incidentId, serviceId, eventType, summary, JSON.stringify(metadata)]
  );
}

export async function startAttribution(incidentId, options = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  return withOtelSpan(
    "r2.startAttribution",
    { "service.id": incident.service_id, "service.name": incident.service_name, "incident.id": incidentId },
    async (otelCtx) => {
      await sql.query(`UPDATE incidents SET status = 'ATTRIBUTING' WHERE id = $1`, [incidentId]);
      await recordHistory(incidentId, incident.service_id, "r2_attribution_started", "R2 root cause attribution started", {
        trace_id: otelCtx?.traceId || null,
      });

      const evidence = await collectIncidentEvidence(incident);
      let r9Context = await getStoredEvidenceContext(incidentId, { scenarioId: evidence.scenario_id }).catch(() => null);
      if (!r9Context && options.autoBuildR9Context !== false) {
        r9Context = await buildAndPersistEvidenceContext(incidentId, {
          scenarioId: evidence.scenario_id,
          useGemini: false,
        }).catch(() => null);
      }
      await recordHistory(incidentId, incident.service_id, "r2_evidence_collected", "Collected metrics, logs, traces, latency onset, and config revisions", {
        metrics: evidence.metrics.length,
        logs: evidence.logs.length,
        traces: evidence.traces.length,
        config_revisions: evidence.config_revisions.length,
        missing_evidence: evidence.missing_evidence,
        latency_analysis: evidence.latency_analysis,
        trace_id: otelCtx?.traceId || null,
      });

      const mechanismResult = classifyFailureMechanism(evidence);
      const candidates = analyzeConfigCandidates(evidence, mechanismResult, incident);
      const disprovedHypotheses = candidates
        .filter((c) => !c.selected && c.exclusion_reason)
        .map((c) => ({
          id: c.id,
          object_name: c.object_name,
          field: c.field,
          commit_sha: c.commit_sha,
          reason: c.exclusion_reason,
          type: "DISPROVED_BY_EVIDENCE",
        }));

      const geminiFn = options.analyzeWithGeminiFn ?? analyzeWithGemini;
      const aiResponse = await geminiFn({
        incident: {
          id: incident.id,
          incident_code: incident.incident_code,
          service_name: incident.service_name,
          title: incident.title,
          severity: incident.severity,
          detected_at: incident.detected_at,
          scenario_id: evidence.scenario_id,
        },
        deterministic_mechanism: mechanismResult,
        candidate_changes: candidates.slice(0, 10),
        metrics: evidence.metrics.slice(0, 20),
        logs: evidence.logs.slice(0, 30),
        traces: evidence.traces.slice(0, 30),
        latency_analysis: evidence.latency_analysis,
        missing_evidence: evidence.missing_evidence,
      });

      const validation = aiResponse.ok
        ? validateAttribution(aiResponse.data, evidence, mechanismResult, candidates)
        : { status: "NEEDS_REVIEW", valid: false, reasons: [aiResponse.error] };

      const finalStatus = validation.status;
      const attributionPayload = {
        scenario_id: evidence.scenario_id,
        investigation_status: finalStatus,
        ai_proposed: aiResponse.ok ? aiResponse.data : { error: aiResponse.error },
        backend_validation: validation,
        validated_attribution: validation.valid ? aiResponse.data : null,
        deterministic_mechanism: mechanismResult,
        latency_analysis: evidence.latency_analysis,
        correlated_trace_ids: evidence.correlated_trace_ids || [],
        r9_context_id: r9Context?.id || null,
        r9_completeness_status: r9Context?.completeness_status || null,
        r9_correlation_count: r9Context?.correlation_count ?? null,
        evidence_counts: {
          metrics: evidence.metrics.length,
          logs: evidence.logs.length,
          traces: evidence.traces.length,
          config_revisions: evidence.config_revisions.length,
          unique_evidence_total:
            evidence.metrics.length +
            evidence.logs.length +
            evidence.traces.length +
            evidence.config_revisions.length,
          r9_correlation_count: r9Context?.correlation_count ?? 0,
          r9_completeness_status: r9Context?.completeness_status || null,
        },
        execution_trace_id: getActiveOtelContext()?.traceId || otelCtx?.traceId || null,
        missing_evidence: evidence.missing_evidence,
        signal_diagnostics: evidence.signal_diagnostics,
        disproved_hypotheses: disprovedHypotheses,
        human_review: incident.attributed_cause?.human_review || null,
        updated_at: new Date().toISOString(),
      };

      await sql.query(
        `UPDATE incidents SET status = $1, attributed_cause = $2::jsonb WHERE id = $3`,
        [finalStatus, JSON.stringify(attributionPayload), incidentId]
      );

      await recordHistory(
        incidentId,
        incident.service_id,
        finalStatus === "ATTRIBUTED" ? "r2_attribution_accepted" : "r2_attribution_needs_review",
        `R2 validation completed with status ${finalStatus}`,
        { reasons: validation.reasons, trace_id: otelCtx?.traceId || null }
      );

      return {
        incident_id: incidentId,
        status: finalStatus,
        attribution: attributionPayload,
      };
    }
  );
}

export async function getAttribution(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;
  return {
    incident,
    attribution: incident.attributed_cause || null,
  };
}

export async function getEvidence(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;
  const evidence = await collectIncidentEvidence(incident);
  const r9Context = await getStoredEvidenceContext(incidentId, { scenarioId: evidence.scenario_id }).catch(() => null);
  return { incident_id: incidentId, ...evidence, r9_context: r9Context };
}

export async function getCandidates(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;
  const evidence = await collectIncidentEvidence(incident);
  const mechanismResult = classifyFailureMechanism(evidence);
  const candidates = analyzeConfigCandidates(evidence, mechanismResult, incident);
  return { incident_id: incidentId, mechanism: mechanismResult, candidates };
}

export async function submitHumanReview(incidentId, { action, corrected_cause, explanation, reviewer = "sre-operator" }) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const existing = incident.attributed_cause || {};
  const reviewRecord = {
    action,
    reviewer,
    explanation: explanation || "",
    corrected_cause: action === "correct" ? corrected_cause : null,
    previous_attribution: existing.validated_attribution || existing.ai_proposed || null,
    reviewed_at: new Date().toISOString(),
  };

  const nextStatus = action === "reject" ? "NEEDS_REVIEW" : "ATTRIBUTED";
  const updatedPayload = {
    ...existing,
    investigation_status: nextStatus,
    human_review: reviewRecord,
  };

  await sql.query(
    `UPDATE incidents SET status = $1, attributed_cause = $2::jsonb WHERE id = $3`,
    [nextStatus, JSON.stringify(updatedPayload), incidentId]
  );

  await recordHistory(
    incidentId,
    incident.service_id,
    "r2_human_review",
    `Human review '${action}' by ${reviewer}`,
    reviewRecord
  );

  return { incident_id: incidentId, status: nextStatus, human_review: reviewRecord };
}
