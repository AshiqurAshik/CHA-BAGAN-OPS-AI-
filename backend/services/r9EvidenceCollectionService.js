import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { selectIncidentForEvidence } from "./r9EvidenceDiscoveryService.js";
import { evaluateServiceSlo } from "./sloService.js";
import { evaluateAdvancedSlo } from "./r8SloEvaluationService.js";

const SECRET_KEY_RE = /(password|secret|token|api[_-]?key|authorization|connection_?string|private[_-]?key)/i;

/**
 * Redact sensitive keys defensively before persisting or rendering original source records.
 */
export function sanitizeRecordData(val, depth = 0) {
  if (val === null || val === undefined || depth > 5) return val;
  if (Array.isArray(val)) return val.map((item) => sanitizeRecordData(item, depth + 1));
  if (typeof val === "object" && !(val instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeRecordData(v, depth + 1);
      }
    }
    return out;
  }
  return val;
}

export function parseValidTimestamp(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function classifyTimelinePhase(tsIso, incidentDetectedIso, incidentResolvedIso = null) {
  if (!tsIso || !incidentDetectedIso) return "UNKNOWN_TIMESTAMP";
  const ts = new Date(tsIso).getTime();
  const det = new Date(incidentDetectedIso).getTime();
  if (Number.isNaN(ts) || Number.isNaN(det)) return "UNKNOWN_TIMESTAMP";
  if (ts < det - 60000) return "BEFORE";
  const endWindow = incidentResolvedIso ? new Date(incidentResolvedIso).getTime() : det + 15 * 60000;
  if (ts <= Math.max(det + 5 * 60000, endWindow)) return "DURING";
  return "AFTER";
}

/**
 * R9 Stage 4 — Evidence Normalization
 * Converts raw heterogeneous DB/module records into a unified evidence record schema
 * while preserving original records, unknown service names, and missing timestamps.
 */
export function normalizeEvidenceItem({
  incidentId,
  evidenceType,
  sourceTable,
  sourceRecordId,
  serviceId = null,
  serviceName = null,
  scenarioId = "LIVE",
  timestamp = null,
  traceId = null,
  requestId = null,
  severityOrStatus = null,
  summary = "",
  originalRecord = {},
  moduleName = "R9",
  incidentDetectedAt = null,
  incidentResolvedAt = null,
}) {
  const isoTs = parseValidTimestamp(timestamp);
  const missingFields = [];
  if (!isoTs) missingFields.push("timestamp");
  if (!serviceId) missingFields.push("service_id");
  if ((evidenceType === "log" || evidenceType === "trace") && !traceId) missingFields.push("trace_id");
  if (evidenceType === "request" && !requestId) missingFields.push("request_id");

  const completeness =
    missingFields.length === 0
      ? "COMPLETE"
      : missingFields.length >= 2
      ? "INCOMPLETE"
      : "PARTIAL";

  const sanitizedOriginal = sanitizeRecordData(originalRecord);
  const timelinePhase = classifyTimelinePhase(isoTs, incidentDetectedAt, incidentResolvedAt);

  return {
    deterministic_key: `${incidentId}::${scenarioId}::${sourceTable}::${sourceRecordId}`,
    incident_id: incidentId,
    evidence_type: evidenceType,
    source_table: sourceTable,
    source_record_id: String(sourceRecordId),
    service_id: serviceId || null,
    service_name: serviceName || null,
    scenario_id: String(scenarioId || "LIVE"),
    timestamp: isoTs,
    trace_id: traceId || null,
    request_id: requestId || null,
    normalized_data: {
      summary: String(summary || `${evidenceType} from ${sourceTable}`),
      severity_or_status: severityOrStatus || "OBSERVED",
      timeline_phase: timelinePhase,
      completeness,
      missing_fields: missingFields,
      source_reference: {
        source_table: sourceTable,
        source_record_id: String(sourceRecordId),
        module: moduleName,
      },
      original_record: sanitizedOriginal,
    },
  };
}

/**
 * R9 Stage 3 & 4 — Collect and normalize evidence across all R1-R8 sources.
 * Graceful on per-source failures; preserves partial results and strict scenario isolation.
 */
export async function collectNormalizedEvidence(incidentId, options = {}) {
  const selection = await selectIncidentForEvidence(incidentId, options);
  if (!selection) return null;

  const { incident, scenario_id: scenarioId, candidate_targets: targets, window } = selection;
  const serviceId = incident.service_id;
  const serviceName = incident.service_name;
  const perSourceLimit = Math.min(200, Math.max(20, Number(options.limitPerSource) || 120));

  const sourceErrors = [];
  const safeQuery = async (sourceKey, fn, fallback = []) => {
    try {
      return await fn();
    } catch (err) {
      sourceErrors.push({ source: sourceKey, error: err.message });
      return fallback;
    }
  };

  // Initial pass: collect service & window metrics, logs, requests, service_obs, config_revisions, remediation, history
  const [
    metricRows,
    logRows,
    directSpanRows,
    requestRows,
    svcObsRows,
    configRows,
    planRows,
    historyRows,
    r1Eval,
    r8Eval,
  ] = await Promise.all([
    safeQuery("metric_series", () =>
      sql.query(
        `SELECT id, metric_name, value, labels, window_start, window_end, created_at
         FROM metric_series
         WHERE labels->>'scenario_id' = $1
           AND (labels->>'service_id' = $2 OR labels->>'service_name' = $3 OR (labels->>'service_id') IS NULL)
         ORDER BY window_end DESC
         LIMIT $4`,
        [scenarioId, serviceId, serviceName, perSourceLimit]
      )
    ),
    safeQuery("log_lines", () =>
      sql.query(
        `SELECT id, scenario_id, logged_at, service_name, service_id, level, message, trace_id
         FROM log_lines
         WHERE scenario_id = $1
           AND (
             service_id = $2
             OR service_name = $3
             OR (service_id IS NULL AND logged_at BETWEEN $4 AND $5)
           )
         ORDER BY logged_at DESC
         LIMIT $6`,
        [scenarioId, serviceId, serviceName, window.start_utc, window.end_utc, perSourceLimit]
      )
    ),
    safeQuery("trace_spans", () =>
      sql.query(
        `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
         FROM trace_spans
         WHERE scenario_id = $1
           AND (service_id = $2 OR service_name = $3)
         ORDER BY id DESC
         LIMIT $4`,
        [scenarioId, serviceId, serviceName, perSourceLimit]
      )
    ),
    safeQuery("request_observations", () =>
      sql.query(
        `SELECT id, scenario_id, request_id, service_id, route, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
         FROM request_observations
         WHERE scenario_id = $1 AND service_id = $2
         ORDER BY observed_at DESC
         LIMIT $3`,
        [scenarioId, serviceId, perSourceLimit]
      )
    ),
    safeQuery("service_observations", () =>
      sql.query(
        `SELECT id, service_id, status, request_rate, error_rate, latency_p95, observed_at
         FROM service_observations
         WHERE service_id = $1
         ORDER BY observed_at DESC
         LIMIT 25`,
        [serviceId]
      )
    ),
    safeQuery("config_revisions", () =>
      sql.query(
        `SELECT id, scenario_id, repository, path, object_kind, object_name, field, previous_value, current_value, commit_sha, author, committed_at, message, is_emergency
         FROM config_revisions
         WHERE scenario_id = $1
           AND (object_name = ANY($2::text[]) OR path ILIKE $3)
         ORDER BY committed_at DESC
         LIMIT 50`,
        [scenarioId, targets, `%${serviceName}%`]
      )
    ),
    safeQuery("remediation_plans", () =>
      sql.query(
        `SELECT id, incident_id, actions, ladder_level, idempotency_class, reversibility_class, blast_radius, requires_approval, approval_state, created_at, updated_at
         FROM remediation_plans
         WHERE incident_id = $1
         ORDER BY created_at DESC`,
        [incidentId]
      )
    ),
    safeQuery("history_events", () =>
      sql.query(
        `SELECT id, incident_id, service_id, event_type, actor, summary, metadata, created_at
         FROM history_events
         WHERE incident_id = $1 AND event_type NOT LIKE 'r9_%'
         ORDER BY created_at DESC
         LIMIT 100`,
        [incidentId]
      )
    ),
    safeQuery("r1_slo", () =>
      evaluateServiceSlo({
        serviceId,
        scenarioId: scenarioId === "LIVE" ? null : scenarioId,
        persist: false,
      }),
      null
    ),
    safeQuery("r8_slo", () =>
      evaluateAdvancedSlo({
        serviceId,
        scenarioId,
        hours: 72,
        persist: false,
      }),
      null
    ),
  ]);

  // Second pass: follow discovered trace_ids so child/parent spans & correlated logs across trace are connected
  const discoveredTraceIds = [
    ...new Set([
      ...directSpanRows.map((s) => s.trace_id),
      ...logRows.map((l) => l.trace_id),
    ].filter(Boolean)),
  ].slice(0, 40);

  let spanRows = [...directSpanRows];
  let extraLogs = [];

  if (discoveredTraceIds.length > 0) {
    const [linkedSpans, linkedLogs] = await Promise.all([
      safeQuery("trace_spans_linked", () =>
        sql.query(
          `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
           FROM trace_spans
           WHERE scenario_id = $1 AND trace_id = ANY($2::text[])
           LIMIT $3`,
          [scenarioId, discoveredTraceIds, perSourceLimit]
        )
      ),
      safeQuery("log_lines_linked", () =>
        sql.query(
          `SELECT id, scenario_id, logged_at, service_name, service_id, level, message, trace_id
           FROM log_lines
           WHERE scenario_id = $1 AND trace_id = ANY($2::text[])
           LIMIT $3`,
          [scenarioId, discoveredTraceIds, perSourceLimit]
        )
      ),
    ]);

    const seenSpanIds = new Set(spanRows.map((s) => s.id));
    for (const ls of linkedSpans) {
      if (!seenSpanIds.has(ls.id)) {
        seenSpanIds.add(ls.id);
        spanRows.push(ls);
      }
    }

    const seenLogIds = new Set(logRows.map((l) => l.id));
    for (const ll of linkedLogs) {
      if (!seenLogIds.has(ll.id)) {
        seenLogIds.add(ll.id);
        extraLogs.push(ll);
      }
    }
  }

  const allLogs = [...logRows, ...extraLogs];
  const items = [];

  // Normalize Incident anchor node
  items.push(
    normalizeEvidenceItem({
      incidentId,
      evidenceType: "incident",
      sourceTable: "incidents",
      sourceRecordId: incident.id,
      serviceId: incident.service_id,
      serviceName: incident.service_name,
      scenarioId,
      timestamp: incident.detected_at,
      severityOrStatus: `${incident.severity} (${incident.status})`,
      summary: `${incident.incident_code}: ${incident.title}`,
      originalRecord: incident,
      moduleName: "R1/R2 Incident",
      incidentDetectedAt: incident.detected_at,
      incidentResolvedAt: incident.resolved_at,
    })
  );

  for (const m of metricRows) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "metric",
        sourceTable: "metric_series",
        sourceRecordId: m.id,
        serviceId: m.labels?.service_id || null,
        serviceName: m.labels?.service_name || null,
        scenarioId: m.labels?.scenario_id || scenarioId,
        timestamp: m.window_end || m.window_start || m.created_at,
        severityOrStatus: "RECORDED",
        summary: `${m.metric_name}=${m.value} (${m.labels?.service_name || "unknown"})`,
        originalRecord: m,
        moduleName: "R7/R8 Metrics",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const l of allLogs) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "log",
        sourceTable: "log_lines",
        sourceRecordId: l.id,
        serviceId: l.service_id,
        serviceName: l.service_name,
        scenarioId: l.scenario_id,
        timestamp: l.logged_at,
        traceId: l.trace_id,
        severityOrStatus: l.level,
        summary: `[${l.level}] ${l.service_name}: ${String(l.message || "").slice(0, 140)}`,
        originalRecord: l,
        moduleName: "R7 Logs",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const sp of spanRows) {
    const spanTs = sp.attributes?.timestamp || sp.attributes?.start_time || null;
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "trace",
        sourceTable: "trace_spans",
        sourceRecordId: sp.id,
        serviceId: sp.service_id,
        serviceName: sp.service_name,
        scenarioId: sp.scenario_id,
        timestamp: spanTs || incident.detected_at,
        traceId: sp.trace_id,
        severityOrStatus: sp.status_code,
        summary: `${sp.service_name} ${sp.attributes?.operation || sp.span_kind} (${sp.status_code})`,
        originalRecord: sp,
        moduleName: "R7 Traces",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const r of requestRows) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "request",
        sourceTable: "request_observations",
        sourceRecordId: r.id,
        serviceId: r.service_id,
        serviceName,
        scenarioId: r.scenario_id,
        timestamp: r.observed_at,
        requestId: r.request_id,
        severityOrStatus: `${r.outcome} (attempt ${r.attempt_number})`,
        summary: `${r.route} -> ${r.outcome} (attempt #${r.attempt_number}${r.latency_ms != null ? `, ${r.latency_ms}ms` : ""})`,
        originalRecord: r,
        moduleName: "R1/R3 Requests",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const so of svcObsRows) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "service_observation",
        sourceTable: "service_observations",
        sourceRecordId: so.id,
        serviceId: so.service_id,
        serviceName,
        scenarioId,
        timestamp: so.observed_at,
        severityOrStatus: so.status,
        summary: `${serviceName}: status=${so.status}, err=${so.error_rate}%, p95=${so.latency_p95 ?? "N/A"}ms`,
        originalRecord: so,
        moduleName: "Service Health",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const cr of configRows) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "config_revision",
        sourceTable: "config_revisions",
        sourceRecordId: cr.id,
        serviceId,
        serviceName,
        scenarioId: cr.scenario_id,
        timestamp: cr.committed_at,
        severityOrStatus: cr.is_emergency ? "EMERGENCY" : "COMMITTED",
        summary: `${cr.object_kind}/${cr.object_name}.${cr.field}: ${cr.previous_value} -> ${cr.current_value} (${String(cr.commit_sha || "").slice(0, 7)})`,
        originalRecord: cr,
        moduleName: "Config Revisions",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const pl of planRows) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "remediation",
        sourceTable: "remediation_plans",
        sourceRecordId: pl.id,
        serviceId,
        serviceName,
        scenarioId,
        timestamp: pl.updated_at || pl.created_at,
        severityOrStatus: pl.approval_state,
        summary: `R4 Plan: ${pl.actions?.recommended?.action_name || "Recovery Plan"} (${pl.approval_state})`,
        originalRecord: pl,
        moduleName: "R4 Recovery Plan",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  for (const h of historyRows) {
    const isVerification = h.event_type.includes("verif") || h.event_type === "recovery_verified" || h.event_type === "incident_resolved";
    const isAction = h.event_type.startsWith("action_") || h.event_type === "human_review_required";
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: isVerification ? "verification" : isAction ? "remediation" : "history_event",
        sourceTable: "history_events",
        sourceRecordId: h.id,
        serviceId: h.service_id || serviceId,
        serviceName,
        scenarioId,
        timestamp: h.created_at,
        traceId: h.metadata?.trace_id || null,
        severityOrStatus: h.event_type,
        summary: `[${h.event_type}] ${h.summary}`,
        originalRecord: h,
        moduleName: isVerification ? "R6 Verification" : isAction ? "R5 Remediation" : "Audit History",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  if (r1Eval && r1Eval.sli) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "slo_evaluation",
        sourceTable: "slo_evaluations_r1",
        sourceRecordId: `r1:${serviceId}:${scenarioId}`,
        serviceId,
        serviceName,
        scenarioId,
        timestamp: r1Eval.evaluated_at || incident.detected_at,
        severityOrStatus: r1Eval.sli.status,
        summary: `R1 SLO: SLI=${r1Eval.sli.sli_percentage ?? "N/A"}%, target=${r1Eval.config?.objective}%, p95=${r1Eval.latency?.p95_ms ?? "N/A"}ms`,
        originalRecord: {
          sli: r1Eval.sli,
          latency: r1Eval.latency,
          burn_rate: r1Eval.burn_rate,
          telemetry_source: r1Eval.telemetry_source,
        },
        moduleName: "R1 SLO",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  if (r8Eval && r8Eval.overview) {
    items.push(
      normalizeEvidenceItem({
        incidentId,
        evidenceType: "slo_evaluation",
        sourceTable: "slo_evaluations_r8",
        sourceRecordId: `r8:${serviceId}:${scenarioId}`,
        serviceId,
        serviceName,
        scenarioId,
        timestamp: r8Eval.evaluated_at_utc || incident.detected_at,
        severityOrStatus: r8Eval.status,
        summary: `R8 72h SLO: status=${r8Eval.status}, SLI=${r8Eval.overview.overall_sli ?? "N/A"}%, resets=${r8Eval.telemetry_integrity?.counter_reset_count ?? 0}, hidden_merchant_fail=${r8Eval.merchant_slo?.hidden_failure_detected ?? false}`,
        originalRecord: {
          status: r8Eval.status,
          overview: r8Eval.overview,
          latency_slo: r8Eval.latency_slo,
          telemetry_integrity: r8Eval.telemetry_integrity,
          merchant_slo: r8Eval.merchant_slo,
          low_traffic_guard: r8Eval.low_traffic_guard,
        },
        moduleName: "R8 Advanced SLO",
        incidentDetectedAt: incident.detected_at,
        incidentResolvedAt: incident.resolved_at,
      })
    );
  }

  return {
    incident,
    scenario_id: scenarioId,
    window,
    items,
    source_errors: sourceErrors,
    counts_by_type: items.reduce((acc, item) => {
      acc[item.evidence_type] = (acc[item.evidence_type] || 0) + 1;
      return acc;
    }, {}),
    collected_at: new Date().toISOString(),
  };
}
