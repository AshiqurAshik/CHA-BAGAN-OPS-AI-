import { sql } from "../config/neon.js";
import { summarizeEvidenceWithGemini } from "../adapters/geminiAdapter.js";
import { withOtelSpan } from "../config/otel.js";
import { ensureR9Schema } from "./r9Schema.js";
import { selectIncidentForEvidence } from "./r9EvidenceDiscoveryService.js";
import { collectNormalizedEvidence } from "./r9EvidenceCollectionService.js";
import { assessAndValidateEvidence } from "./r9EvidenceValidationService.js";
import { correlateEvidenceRecords } from "./r9EvidenceCorrelationService.js";

const PROMPT_INJECTION_PATTERNS = /ignore previous instructions|execute roll_back|override safety|declare root cause immediately/i;

/**
 * Validate Gemini evidence summary strictly against retrieved source IDs and block prompt-injection artifacts.
 */
export function validateGeminiEvidenceSummary(aiOutput, retrievedRecords = []) {
  if (!aiOutput || typeof aiOutput !== "object") {
    return { valid: false, reason: "Malformed Gemini evidence summary", sanitized: null };
  }
  const validSourceIds = new Set([
    ...retrievedRecords.map((r) => String(r.id)),
    ...retrievedRecords.map((r) => String(r.source_record_id)),
  ]);

  const highlights = Array.isArray(aiOutput.relationship_highlights)
    ? aiOutput.relationship_highlights
        .filter((h) => h && typeof h.summary === "string")
        .map((h) => {
          const cited = Array.isArray(h.cited_record_ids)
            ? h.cited_record_ids.map(String).filter((id) => validSourceIds.has(id))
            : [];
          return {
            summary: PROMPT_INJECTION_PATTERNS.test(h.summary)
              ? "[Filtered suspicious instruction-like text]"
              : h.summary,
            cited_record_ids: cited,
          };
        })
    : [];

  const execSummary = String(aiOutput.executive_summary || "");
  if (PROMPT_INJECTION_PATTERNS.test(execSummary)) {
    return {
      valid: false,
      reason: "Rejected Gemini output containing embedded prompt-injection instruction patterns",
      sanitized: null,
    };
  }

  return {
    valid: true,
    reason: null,
    sanitized: {
      advisory_only: true,
      executive_summary: execSummary,
      relationship_highlights: highlights,
      evidence_gaps: Array.isArray(aiOutput.evidence_gaps) ? aiOutput.evidence_gaps.map(String) : [],
      suggested_next_checks: Array.isArray(aiOutput.suggested_next_checks)
        ? aiOutput.suggested_next_checks.map(String)
        : [],
    },
  };
}

/**
 * R9 Stage 3, 4, 6, 7 & 8 — Collect, normalize, validate, and idempotently index evidence into PostgreSQL.
 */
export async function collectAndIndexIncidentEvidence(incidentId, options = {}) {
  await ensureR9Schema();
  return withOtelSpan("r9.collectAndIndexEvidence", { "incident.id": incidentId }, async () => {
    const collected = await collectNormalizedEvidence(incidentId, options);
    if (!collected) return null;

    const selection = await selectIncidentForEvidence(incidentId, options);
    const { items: validatedItems, quality_summary: qualitySummary } = assessAndValidateEvidence(
      collected.items,
      {
        incident: collected.incident,
        scenarioId: collected.scenario_id,
        window: collected.window,
        staleThresholdHours: options.staleThresholdHours ?? 24,
      }
    );

    const persistedRows = [];
    if (validatedItems.length > 0) {
      const queries = validatedItems.map((item) =>
        sql.query(
          `INSERT INTO evidence_records (
             incident_id, evidence_type, source_table, source_record_id,
             service_id, service_name, scenario_id, timestamp,
             trace_id, request_id, normalized_data, validation_status, relevance_level
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)
           ON CONFLICT (incident_id, scenario_id, source_table, source_record_id)
           DO UPDATE SET
             service_id = EXCLUDED.service_id,
             service_name = EXCLUDED.service_name,
             timestamp = EXCLUDED.timestamp,
             trace_id = EXCLUDED.trace_id,
             request_id = EXCLUDED.request_id,
             normalized_data = EXCLUDED.normalized_data,
             validation_status = EXCLUDED.validation_status,
             relevance_level = EXCLUDED.relevance_level
           RETURNING *`,
          [
            item.incident_id,
            item.evidence_type,
            item.source_table,
            item.source_record_id,
            item.service_id,
            item.service_name,
            item.scenario_id,
            item.timestamp,
            item.trace_id,
            item.request_id,
            JSON.stringify(item.normalized_data),
            item.validation_status,
            item.relevance_level,
          ]
        )
      );

      const txRes = await sql.transaction(queries);
      for (const rows of txRes) {
        if (rows[0]) persistedRows.push(rows[0]);
      }
    }

    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'r9_evidence_collected', 'r9-evidence-engine', $3, $4::jsonb)`,
      [
        incidentId,
        collected.incident.service_id,
        `Collected & indexed ${persistedRows.length} normalized evidence record(s) in scenario '${collected.scenario_id}'.`,
        JSON.stringify({
          scenario_id: collected.scenario_id,
          evidence_count: persistedRows.length,
          quality_summary: qualitySummary,
          source_errors: collected.source_errors,
        }),
      ]
    );

    return {
      incident: collected.incident,
      scenario_id: collected.scenario_id,
      window: collected.window,
      candidate_targets: selection?.candidate_targets || [],
      evidence_count: persistedRows.length,
      records: persistedRows,
      quality_summary: qualitySummary,
      source_errors: collected.source_errors,
      collected_at: collected.collected_at,
    };
  });
}

/**
 * R9 Stage 5 — Correlate indexed evidence records deterministically & idempotently persist edges.
 */
export async function correlateAndPersistEvidence(incidentId, options = {}) {
  await ensureR9Schema();
  return withOtelSpan("r9.correlateEvidence", { "incident.id": incidentId }, async () => {
    const selection = await selectIncidentForEvidence(incidentId, options);
    if (!selection) return null;

    const { incident, scenario_id: scenarioId, candidate_targets: candidateTargets } = selection;

    let records = await sql.query(
      `SELECT * FROM evidence_records
       WHERE incident_id = $1 AND scenario_id = $2
       ORDER BY timestamp ASC NULLS LAST, created_at ASC`,
      [incidentId, scenarioId]
    );

    if (records.length === 0 || options.recollect) {
      const colRes = await collectAndIndexIncidentEvidence(incidentId, options);
      records = colRes?.records || [];
    }

    const corr = correlateEvidenceRecords(records, { incident, candidateTargets });

    const persistedEdges = [];
    if (corr.relationships.length > 0) {
      const edgeQueries = corr.relationships
        .filter((rel) => rel.source_evidence_id && rel.target_evidence_id)
        .map((rel) =>
          sql.query(
            `INSERT INTO evidence_relationships (
               incident_id, scenario_id, source_evidence_id, target_evidence_id,
               relationship_type, matching_criteria, explanation
             ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
             ON CONFLICT (incident_id, scenario_id, source_evidence_id, target_evidence_id, relationship_type)
             DO UPDATE SET
               matching_criteria = EXCLUDED.matching_criteria,
               explanation = EXCLUDED.explanation
             RETURNING *`,
            [
              incidentId,
              scenarioId,
              rel.source_evidence_id,
              rel.target_evidence_id,
              rel.relationship_type,
              JSON.stringify({
                ...rel.matching_criteria,
                time_difference_seconds: rel.time_difference_seconds,
                strength: rel.strength,
                supporting_records: rel.supporting_records,
              }),
              rel.explanation,
            ]
          )
        );

      if (edgeQueries.length > 0) {
        const txRes = await sql.transaction(edgeQueries);
        for (const rows of txRes) {
          if (rows[0]) persistedEdges.push(rows[0]);
        }
      }
    }

    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'r9_evidence_correlated', 'r9-evidence-engine', $3, $4::jsonb)`,
      [
        incidentId,
        incident.service_id,
        `Correlated ${persistedEdges.length} deterministic evidence relationship(s) for ${incident.incident_code}.`,
        JSON.stringify({
          scenario_id: scenarioId,
          correlation_count: persistedEdges.length,
          request_groups: corr.request_groups.length,
        }),
      ]
    );

    return {
      incident,
      scenario_id: scenarioId,
      record_count: records.length,
      correlation_count: persistedEdges.length,
      relationships: persistedEdges,
      request_groups: corr.request_groups,
      logical_failed_requests_deduped: corr.logical_failed_requests_deduped,
      timeline: corr.timeline,
    };
  });
}

/**
 * R9 Stage 9 — Build and persist consolidated Unified Incident Evidence Context.
 */
export async function buildAndPersistEvidenceContext(incidentId, options = {}) {
  await ensureR9Schema();
  return withOtelSpan("r9.buildEvidenceContext", { "incident.id": incidentId }, async () => {
    const collected = await collectAndIndexIncidentEvidence(incidentId, options);
    if (!collected) return null;

    const correlated = await correlateAndPersistEvidence(incidentId, { ...options, recollect: false });
    const records = collected.records;
    const relationships = correlated?.relationships || [];
    const { incident, scenario_id: scenarioId, window, quality_summary: qualitySummary } = collected;

    const missingEvidence = [];
    const typesPresent = new Set(records.map((r) => r.evidence_type));
    if (!typesPresent.has("metric") && !typesPresent.has("slo_evaluation")) missingEvidence.push("metric_series");
    if (!typesPresent.has("log")) missingEvidence.push("log_lines");
    if (!typesPresent.has("trace")) missingEvidence.push("trace_spans");
    if (!typesPresent.has("config_revision")) missingEvidence.push("config_revisions");

    const completenessStatus =
      missingEvidence.length === 0
        ? "COMPLETE"
        : typesPresent.size > 1
        ? "PARTIAL"
        : "INSUFFICIENT_DATA";

    const affectedServices = [
      ...new Map(
        records
          .filter((r) => r.service_name)
          .map((r) => [
            `${r.service_id || "unknown"}::${r.service_name}`,
            { service_id: r.service_id, service_name: r.service_name, unknown_identity: !r.service_id },
          ])
      ).values(),
    ];

    // Safe non-authoritative Gemini evidence summarization (optional; deterministic core always succeeds)
    const geminiFn = options.summarizeWithGeminiFn ?? summarizeEvidenceWithGemini;
    let aiSummary = {
      available: false,
      status: "SKIPPED_OR_UNAVAILABLE",
      summary: null,
      fallback_summary: `Retrieved ${records.length} evidence records and ${relationships.length} correlated relationships across ${typesPresent.size} signal types (${completenessStatus}).`,
    };

    if (options.useGemini !== false) {
      const compactPackage = {
        incident: {
          code: incident.incident_code,
          service: incident.service_name,
          severity: incident.severity,
          detected_at: incident.detected_at,
        },
        evidence_records: records.slice(0, 35).map((r) => ({
          id: r.id,
          source_record_id: r.source_record_id,
          type: r.evidence_type,
          service: r.service_name,
          timestamp: r.timestamp,
          summary: r.normalized_data?.summary,
          relevance: r.relevance_level,
          validation: r.validation_status,
        })),
        relationships: relationships.slice(0, 25).map((e) => ({
          type: e.relationship_type,
          explanation: e.explanation,
        })),
        missing_evidence: missingEvidence,
      };
      const aiRes = await geminiFn(compactPackage).catch((err) => ({ ok: false, error: err.message }));
      if (aiRes?.ok) {
        const val = validateGeminiEvidenceSummary(aiRes.data, records);
        if (val.valid) {
          aiSummary = {
            available: true,
            status: "VERIFIED_ADVISORY",
            summary: val.sanitized,
            fallback_summary: aiSummary.fallback_summary,
          };
        } else {
          aiSummary.status = "REJECTED_BY_GUARD";
          aiSummary.guard_reason = val.reason;
        }
      } else if (aiRes?.error) {
        aiSummary.error = aiRes.error;
      }
    }

    const contextData = {
      incident_summary: {
        id: incident.id,
        incident_code: incident.incident_code,
        title: incident.title,
        summary: incident.summary,
        severity: incident.severity,
        status: incident.status,
        service_id: incident.service_id,
        service_name: incident.service_name,
        detected_at: incident.detected_at,
        resolved_at: incident.resolved_at,
      },
      scenario_id: scenarioId,
      affected_services: affectedServices,
      investigation_window: window,
      evidence_inventory: collected.records.reduce((acc, r) => {
        acc[r.evidence_type] = (acc[r.evidence_type] || 0) + 1;
        return acc;
      }, {}),
      correlated_groups: {
        relationships_by_type: relationships.reduce((acc, r) => {
          acc[r.relationship_type] = (acc[r.relationship_type] || 0) + 1;
          return acc;
        }, {}),
        request_groups: correlated?.request_groups || [],
        logical_failed_requests_deduped: correlated?.logical_failed_requests_deduped || 0,
      },
      timeline: correlated?.timeline || [],
      config_history: records
        .filter((r) => r.evidence_type === "config_revision")
        .map((r) => ({ id: r.id, source_record_id: r.source_record_id, ...r.normalized_data?.original_record })),
      metrics_summary: records
        .filter((r) => r.evidence_type === "metric" || r.evidence_type === "slo_evaluation")
        .slice(0, 30)
        .map((r) => ({ id: r.id, source_table: r.source_table, summary: r.normalized_data?.summary, timestamp: r.timestamp })),
      logs_summary: records
        .filter((r) => r.evidence_type === "log")
        .slice(0, 30)
        .map((r) => ({ id: r.id, source_record_id: r.source_record_id, level: r.normalized_data?.severity_or_status, trace_id: r.trace_id, summary: r.normalized_data?.summary, timestamp: r.timestamp })),
      traces_summary: records
        .filter((r) => r.evidence_type === "trace")
        .slice(0, 30)
        .map((r) => ({ id: r.id, trace_id: r.trace_id, span_id: r.normalized_data?.original_record?.span_id, parent_span_id: r.normalized_data?.original_record?.parent_span_id, status_code: r.normalized_data?.severity_or_status, service_name: r.service_name })),
      conflicting_evidence: qualitySummary.conflicting_evidence,
      missing_evidence: missingEvidence,
      data_quality: qualitySummary,
      source_references: records.map((r) => ({
        evidence_id: r.id,
        evidence_type: r.evidence_type,
        ...(r.normalized_data?.source_reference || { source_table: r.source_table, source_record_id: r.source_record_id }),
      })),
      ai_assisted_summary: aiSummary,
      generated_at: new Date().toISOString(),
    };

    const saved = await sql.query(
      `INSERT INTO evidence_contexts (
         incident_id, scenario_id, context_data, evidence_count, correlation_count, completeness_status
       ) VALUES ($1, $2, $3::jsonb, $4, $5, $6)
       ON CONFLICT (incident_id, scenario_id)
       DO UPDATE SET
         context_data = EXCLUDED.context_data,
         evidence_count = EXCLUDED.evidence_count,
         correlation_count = EXCLUDED.correlation_count,
         completeness_status = EXCLUDED.completeness_status,
         updated_at = NOW()
       RETURNING *`,
      [
        incidentId,
        scenarioId,
        JSON.stringify(contextData),
        records.length,
        relationships.length,
        completenessStatus,
      ]
    );

    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'r9_context_generated', 'r9-evidence-engine', $3, $4::jsonb)`,
      [
        incidentId,
        incident.service_id,
        `Generated unified R9 evidence context (${records.length} records, ${relationships.length} relationships, completeness=${completenessStatus}).`,
        JSON.stringify({
          context_id: saved[0]?.id,
          scenario_id: scenarioId,
          completeness_status: completenessStatus,
        }),
      ]
    );

    return saved[0];
  });
}

/**
 * Retrieve persisted evidence context (with strict scenario isolation).
 */
export async function getStoredEvidenceContext(incidentId, { scenarioId = null } = {}) {
  await ensureR9Schema();
  const selection = await selectIncidentForEvidence(incidentId, { scenarioId });
  if (!selection) return null;
  const rows = await sql.query(
    `SELECT * FROM evidence_contexts
     WHERE incident_id = $1 AND scenario_id = $2
     LIMIT 1`,
    [incidentId, selection.scenario_id]
  );
  return rows[0] || null;
}

/**
 * R9 Stage 10 — Parameterized Search & Retrieval Service (with pagination & scenario/incident isolation).
 */
export async function searchIndexedEvidence({
  incidentId = null,
  scenarioId = "LIVE",
  serviceId = null,
  serviceName = null,
  evidenceType = null,
  traceId = null,
  requestId = null,
  relevanceLevel = null,
  validationStatus = null,
  timelinePhase = null,
  from = null,
  to = null,
  search = null,
  sort = "timestamp_desc",
  limit = 50,
  offset = 0,
} = {}) {
  await ensureR9Schema();
  const effectiveScenario = String(scenarioId || "LIVE");
  const params = [effectiveScenario];
  let where = `e.scenario_id = $1`;

  if (incidentId) {
    params.push(incidentId);
    where += ` AND e.incident_id = $${params.length}`;
  }
  if (serviceId) {
    params.push(serviceId);
    where += ` AND e.service_id = $${params.length}`;
  }
  if (serviceName) {
    params.push(serviceName);
    where += ` AND e.service_name = $${params.length}`;
  }
  if (evidenceType && evidenceType !== "ALL") {
    params.push(evidenceType);
    where += ` AND e.evidence_type = $${params.length}`;
  }
  if (traceId) {
    params.push(traceId);
    where += ` AND e.trace_id = $${params.length}`;
  }
  if (requestId) {
    params.push(requestId);
    where += ` AND e.request_id = $${params.length}`;
  }
  if (relevanceLevel && relevanceLevel !== "ALL") {
    params.push(relevanceLevel);
    where += ` AND e.relevance_level = $${params.length}`;
  }
  if (validationStatus && validationStatus !== "ALL") {
    params.push(validationStatus);
    where += ` AND e.validation_status = $${params.length}`;
  }
  if (timelinePhase && timelinePhase !== "ALL") {
    params.push(timelinePhase);
    where += ` AND e.normalized_data->>'timeline_phase' = $${params.length}`;
  }
  if (from) {
    params.push(new Date(from).toISOString());
    where += ` AND e.timestamp >= $${params.length}`;
  }
  if (to) {
    params.push(new Date(to).toISOString());
    where += ` AND e.timestamp <= $${params.length}`;
  }
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    where += ` AND (
      e.source_record_id ILIKE $${params.length}
      OR COALESCE(e.service_name, '') ILIKE $${params.length}
      OR COALESCE(e.trace_id, '') ILIKE $${params.length}
      OR COALESCE(e.request_id, '') ILIKE $${params.length}
      OR COALESCE(e.normalized_data->>'summary', '') ILIKE $${params.length}
    )`;
  }

  const orderClause =
    sort === "timestamp_asc"
      ? `e.timestamp ASC NULLS LAST, e.created_at ASC`
      : sort === "relevance"
      ? `CASE e.relevance_level WHEN 'HIGH_RELEVANCE' THEN 1 WHEN 'CONFLICTING' THEN 2 WHEN 'MEDIUM_RELEVANCE' THEN 3 WHEN 'LOW_RELEVANCE' THEN 4 ELSE 5 END ASC, e.timestamp DESC NULLS LAST`
      : `e.timestamp DESC NULLS LAST, e.created_at DESC`;

  const cappedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const countRows = await sql.query(
    `SELECT COUNT(*)::int AS total FROM evidence_records e WHERE ${where}`,
    params
  );

  const queryParams = [...params, cappedLimit, safeOffset];
  const rows = await sql.query(
    `SELECT e.*,
            i.incident_code,
            (
              SELECT COUNT(*)::int FROM evidence_relationships r
              WHERE r.source_evidence_id = e.id OR r.target_evidence_id = e.id
            ) AS correlation_count
     FROM evidence_records e
     LEFT JOIN incidents i ON i.id = e.incident_id
     WHERE ${where}
     ORDER BY ${orderClause}
     LIMIT $${queryParams.length - 1} OFFSET $${queryParams.length}`,
    queryParams
  );

  return {
    records: rows,
    pagination: {
      total: countRows[0]?.total || 0,
      limit: cappedLimit,
      offset: safeOffset,
    },
  };
}

export async function getIndexedEvidenceById(evidenceId, { scenarioId = null } = {}) {
  await ensureR9Schema();
  const params = [evidenceId];
  let where = `e.id = $1`;
  if (scenarioId) {
    params.push(String(scenarioId));
    where += ` AND e.scenario_id = $2`;
  }
  const rows = await sql.query(
    `SELECT e.*, i.incident_code, i.title AS incident_title
     FROM evidence_records e
     LEFT JOIN incidents i ON i.id = e.incident_id
     WHERE ${where}
     LIMIT 1`,
    params
  );
  if (!rows[0]) return null;
  const record = rows[0];

  const rels = await sql.query(
    `SELECT r.*,
            se.evidence_type AS source_type, se.source_record_id AS source_src_id, se.normalized_data->>'summary' AS source_summary,
            te.evidence_type AS target_type, te.source_record_id AS target_src_id, te.normalized_data->>'summary' AS target_summary
     FROM evidence_relationships r
     JOIN evidence_records se ON se.id = r.source_evidence_id
     JOIN evidence_records te ON te.id = r.target_evidence_id
     WHERE r.incident_id = $1 AND r.scenario_id = $2
       AND (r.source_evidence_id = $3 OR r.target_evidence_id = $3)
     ORDER BY r.created_at ASC`,
    [record.incident_id, record.scenario_id, record.id]
  );

  return {
    ...record,
    relationships: rels,
  };
}

export async function getIncidentRelationships(incidentId, { scenarioId = null } = {}) {
  await ensureR9Schema();
  const selection = await selectIncidentForEvidence(incidentId, { scenarioId });
  if (!selection) return null;

  const [records, relationships] = await Promise.all([
    sql.query(
      `SELECT id, incident_id, evidence_type, source_table, source_record_id, service_id, service_name, scenario_id, timestamp, trace_id, request_id, validation_status, relevance_level, normalized_data
       FROM evidence_records
       WHERE incident_id = $1 AND scenario_id = $2
       ORDER BY timestamp ASC NULLS LAST
       LIMIT 250`,
      [incidentId, selection.scenario_id]
    ),
    sql.query(
      `SELECT * FROM evidence_relationships
       WHERE incident_id = $1 AND scenario_id = $2
       ORDER BY created_at ASC`,
      [incidentId, selection.scenario_id]
    ),
  ]);

  return {
    incident_id: incidentId,
    scenario_id: selection.scenario_id,
    nodes: records,
    edges: relationships,
  };
}

export async function getIncidentTimeline(
  incidentId,
  { scenarioId = null, phase = null, evidenceType = null, serviceName = null, from = null, to = null } = {}
) {
  await ensureR9Schema();
  const selection = await selectIncidentForEvidence(incidentId, { scenarioId });
  if (!selection) return null;

  const params = [incidentId, selection.scenario_id];
  let where = `incident_id = $1 AND scenario_id = $2`;
  if (phase && phase !== "ALL") {
    params.push(phase);
    where += ` AND normalized_data->>'timeline_phase' = $${params.length}`;
  }
  if (evidenceType && evidenceType !== "ALL") {
    params.push(evidenceType);
    where += ` AND evidence_type = $${params.length}`;
  }
  if (serviceName && serviceName !== "ALL") {
    params.push(serviceName);
    where += ` AND service_name = $${params.length}`;
  }
  if (from) {
    params.push(new Date(from).toISOString());
    where += ` AND timestamp >= $${params.length}`;
  }
  if (to) {
    params.push(new Date(to).toISOString());
    where += ` AND timestamp <= $${params.length}`;
  }

  const rows = await sql.query(
    `SELECT id, evidence_type, source_table, source_record_id, service_id, service_name, scenario_id, timestamp, trace_id, request_id, validation_status, relevance_level, normalized_data
     FROM evidence_records
     WHERE ${where}
     ORDER BY (timestamp IS NULL) ASC, timestamp ASC, created_at ASC
     LIMIT 300`,
    params
  );

  return {
    incident_id: incidentId,
    scenario_id: selection.scenario_id,
    window: selection.window,
    events: rows,
  };
}
