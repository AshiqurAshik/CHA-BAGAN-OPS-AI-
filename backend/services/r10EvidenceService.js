import { sql } from "../config/neon.js";
import { discoverIncidentEvidenceSources } from "./r9EvidenceDiscoveryService.js";
import {
  buildAndPersistEvidenceContext,
  getIncidentRelationships,
  getStoredEvidenceContext,
  searchIndexedEvidence,
} from "./r9EvidenceContextService.js";
import { getIncidentById } from "./r2EvidenceService.js";

export const SOURCE_CATEGORIES = [
  "metrics",
  "logs",
  "traces",
  "requests",
  "config",
  "service_health",
  "slo",
  "recovery",
];

const EVIDENCE_TYPE_TO_CATEGORY = {
  metric: "metrics",
  log: "logs",
  trace: "traces",
  request: "requests",
  config_revision: "config",
  service_observation: "service_health",
  slo_evaluation: "slo",
  remediation: "recovery",
  verification: "recovery",
  history_event: "recovery",
  incident: "recovery",
};

export function normalizeScenarioId(scenarioId, incident = null) {
  const raw =
    scenarioId ||
    incident?.attributed_cause?.scenario_id ||
    (String(incident?.title || "").includes("(DEMO)") ? "DEMO" : "LIVE");
  return String(raw).toUpperCase() === "DEMO" ? "DEMO" : "LIVE";
}

export function extractLogicalRequestKey(requestId) {
  if (!requestId) return null;
  const s = String(requestId).trim();
  const stripped = s.replace(/-(?:attempt|retry|try)-?\d+$/i, "").replace(/:retry:\d+$/i, "");
  return stripped || s;
}

/**
 * R10.1 — Incident Selection
 * Retrieves incident metadata, R2 attribution, R3 blast radius (if available), and scenario context.
 */
export async function selectIncidentForAttribution(incidentId, options = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const scenarioId = normalizeScenarioId(options.scenarioId, incident);

  let blastRadius = null;
  try {
    const brRows = await sql.query(
      `SELECT * FROM blast_radius_assessments
       WHERE incident_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [incidentId]
    );
    blastRadius = brRows[0] || null;
  } catch {
    blastRadius = null;
  }

  return {
    incident,
    scenario_id: scenarioId,
    r2_attribution: incident.attributed_cause || null,
    r3_blast_radius: blastRadius,
  };
}

/**
 * R10.2 — Evidence Context Retrieval
 * Reuses R9 discovery, context, indexed records, and correlation relationships.
 * Never duplicates R9's collection engine or fabricates evidence.
 */
export async function retrieveMultiSourceEvidence(selection, options = {}) {
  const { incident, scenario_id: scenarioId } = selection;
  const incidentId = incident.id;
  const r9Errors = [];

  let discovery = null;
  try {
    discovery = await discoverIncidentEvidenceSources(incidentId, { scenarioId });
  } catch (err) {
    r9Errors.push({ stage: "discover", error: err.message });
  }

  let r9Context = null;
  try {
    if (options.refreshEvidence) {
      r9Context = await buildAndPersistEvidenceContext(incidentId, {
        scenarioId,
        useGemini: false,
      });
    } else {
      r9Context = await getStoredEvidenceContext(incidentId, { scenarioId });
      if (!r9Context) {
        r9Context = await buildAndPersistEvidenceContext(incidentId, {
          scenarioId,
          useGemini: false,
        });
      }
    }
  } catch (err) {
    r9Errors.push({ stage: "context", error: err.message });
  }

  let indexedRecords = [];
  try {
    let offset = 0;
    const pageSize = 200;
    while (offset < 2000) {
      const searchRes = await searchIndexedEvidence({
        incidentId,
        scenarioId,
        limit: pageSize,
        offset,
      });
      const page = searchRes?.records || [];
      indexedRecords.push(...page);
      const total = searchRes?.pagination?.total ?? page.length;
      if (page.length < pageSize || indexedRecords.length >= total) break;
      offset += pageSize;
    }
  } catch (err) {
    r9Errors.push({ stage: "records", error: err.message });
  }

  let relationships = [];
  try {
    const relRes = await getIncidentRelationships(incidentId, { scenarioId });
    relationships = relRes?.edges || [];
  } catch (err) {
    r9Errors.push({ stage: "relationships", error: err.message });
  }

  const byCategory = Object.fromEntries(SOURCE_CATEGORIES.map((c) => [c, []]));
  for (const rec of indexedRecords) {
    const cat = EVIDENCE_TYPE_TO_CATEGORY[rec.evidence_type];
    if (cat && byCategory[cat]) {
      byCategory[cat].push(rec);
    }
  }

  return {
    incident,
    scenario_id: scenarioId,
    r9_context: r9Context,
    r9_context_id: r9Context?.id || null,
    discovery,
    records: indexedRecords,
    relationships,
    by_category: byCategory,
    r9_errors: r9Errors,
  };
}

/**
 * R10.3 — Evidence Quality Assessment
 * Inspects source availability, timestamps, scenario consistency, service identity,
 * freshness, duplicates, missing identifiers, and conflicts.
 */
export function assessEvidenceQuality(evidenceBundle, options = {}) {
  const { incident, scenario_id: scenarioId, records, relationships, discovery, by_category: byCategory } = evidenceBundle;

  const detectedMs = incident.detected_at ? new Date(incident.detected_at).getTime() : Date.now();
  const resolvedMs = incident.resolved_at ? new Date(incident.resolved_at).getTime() : Date.now();
  const windowBeforeMs = (options.windowBeforeMinutes ?? 180) * 60 * 1000;
  const windowAfterMs = (options.windowAfterMinutes ?? 180) * 60 * 1000;
  const minWindowMs = detectedMs - windowBeforeMs;
  const maxWindowMs = Math.max(resolvedMs, detectedMs) + windowAfterMs;

  const counts = {
    VALID: 0,
    PARTIAL: 0,
    STALE: 0,
    DUPLICATE: 0,
    CONFLICTING: 0,
    UNVERIFIED: 0,
  };

  const seenSourceKeys = new Set();
  const staleRecordIds = new Set();
  const duplicateRecordIds = new Set();
  const conflictingRecordIds = new Set();
  const unverifiedRecordIds = new Set();
  const partialRecordIds = new Set();
  const unknownServiceIdentities = [];
  const missingIdentifiers = [];
  const scenarioMismatches = [];

  const logicalRequestGroups = new Map();

  for (const rec of records) {
    let status = rec.validation_status || "VALID";

    // Scenario isolation check
    if (rec.scenario_id && rec.scenario_id !== scenarioId) {
      status = "UNVERIFIED";
      scenarioMismatches.push({
        evidence_id: rec.id,
        expected: scenarioId,
        actual: rec.scenario_id,
      });
    }

    // Duplicate source check
    const sourceKey = `${rec.source_table}::${rec.source_record_id}`;
    if (seenSourceKeys.has(sourceKey) || status === "DUPLICATE") {
      status = "DUPLICATE";
      duplicateRecordIds.add(rec.id);
    } else {
      seenSourceKeys.add(sourceKey);
    }

    // Timestamp validity & freshness check
    if (rec.timestamp) {
      const tsMs = new Date(rec.timestamp).getTime();
      if (Number.isNaN(tsMs)) {
        if (status === "VALID") status = "PARTIAL";
        missingIdentifiers.push({ evidence_id: rec.id, evidence_type: rec.evidence_type, missing: ["valid_timestamp"] });
      } else if (
        rec.evidence_type !== "slo_evaluation" &&
        rec.evidence_type !== "incident" &&
        (tsMs < minWindowMs || tsMs > maxWindowMs)
      ) {
        status = "STALE";
        staleRecordIds.add(rec.id);
      }
    } else if (rec.evidence_type === "log" || rec.evidence_type === "trace" || rec.evidence_type === "metric") {
      if (status === "VALID") status = "PARTIAL";
      missingIdentifiers.push({ evidence_id: rec.id, evidence_type: rec.evidence_type, missing: ["timestamp"] });
    }

    // Unknown / unmapped service identity check (preserve raw identity)
    if (rec.service_name && !rec.service_id && rec.evidence_type !== "incident") {
      unknownServiceIdentities.push({
        evidence_id: rec.id,
        evidence_type: rec.evidence_type,
        raw_service_name: rec.service_name,
        mapping_status: "UNRESOLVED_SERVICE_IDENTITY",
      });
      if (status === "VALID") status = "UNVERIFIED";
    }

    // Missing trace_id on logs/traces
    if ((rec.evidence_type === "log" || rec.evidence_type === "request") && !rec.trace_id && rec.evidence_type === "log") {
      if (status === "VALID") status = "PARTIAL";
      missingIdentifiers.push({ evidence_id: rec.id, evidence_type: rec.evidence_type, missing: ["trace_id"] });
    }

    // Retry amplification grouping for requests
    if (rec.evidence_type === "request") {
      const reqId = rec.request_id || rec.normalized_data?.request_id || rec.source_record_id;
      const logicalKey = extractLogicalRequestKey(reqId);
      if (logicalKey) {
        if (!logicalRequestGroups.has(logicalKey)) {
          logicalRequestGroups.set(logicalKey, {
            logical_request_id: logicalKey,
            attempts: [],
            failed_attempts: 0,
            user_visible_failure: false,
          });
        }
        const grp = logicalRequestGroups.get(logicalKey);
        grp.attempts.push(rec.id);
        const statusCode = Number(rec.normalized_data?.status_code ?? rec.normalized_data?.raw?.status_code ?? 0);
        const isRetry = Boolean(rec.normalized_data?.is_retry ?? rec.normalized_data?.raw?.is_retry) || reqId !== logicalKey;
        if (statusCode >= 500 || statusCode === 429) {
          grp.failed_attempts += 1;
          if (!isRetry) grp.user_visible_failure = true;
        }
      }
    }

    if (status === "CONFLICTING") conflictingRecordIds.add(rec.id);
    if (status === "PARTIAL") partialRecordIds.add(rec.id);
    if (status === "UNVERIFIED") unverifiedRecordIds.add(rec.id);

    counts[status] = (counts[status] || 0) + 1;
    rec._effective_quality = status;
  }

  // Flag conflict relationships too
  const conflictEdges = (relationships || []).filter((e) => e.relationship_type === "CONFLICTING_OBSERVATION");
  for (const edge of conflictEdges) {
    conflictingRecordIds.add(edge.source_evidence_id);
    conflictingRecordIds.add(edge.target_evidence_id);
  }

  // Build source availability map across all 8 categories
  const sourceAvailability = {};
  for (const cat of SOURCE_CATEGORIES) {
    const catRecords = byCategory[cat] || [];
    const usableCount = catRecords.filter(
      (r) => r._effective_quality !== "STALE" && r._effective_quality !== "DUPLICATE" && r._effective_quality !== "UNVERIFIED"
    ).length;
    const hasConflict = catRecords.some((r) => conflictingRecordIds.has(r.id));
    const hasPartial = catRecords.some((r) => r._effective_quality === "PARTIAL");
    const discoveryMatch = (discovery?.sources || []).find((s) =>
      cat === "config"
        ? s.source_key === "config_revisions"
        : cat === "service_health"
        ? s.source_key === "service_observations"
        : cat === "slo"
        ? s.source_key === "slo_evaluations"
        : cat === "recovery"
        ? s.source_key === "remediation"
        : s.source_key === cat
    );

    let qualityStatus = "NO_DATA";
    if (catRecords.length > 0) {
      if (usableCount === 0) qualityStatus = "STALE_OR_UNVERIFIED";
      else if (hasConflict) qualityStatus = "CONFLICTING";
      else if (hasPartial) qualityStatus = "PARTIAL";
      else qualityStatus = "VALID";
    } else if (discoveryMatch && !discoveryMatch.available) {
      qualityStatus = "UNAVAILABLE";
    }

    sourceAvailability[cat] = {
      category: cat,
      total_records: catRecords.length,
      usable_records: usableCount,
      available: catRecords.length > 0 || Boolean(discoveryMatch?.available),
      quality_status: qualityStatus,
    };
  }

  const authoritativeRecords = records.filter(
    (r) =>
      r._effective_quality !== "STALE" &&
      r._effective_quality !== "DUPLICATE" &&
      r._effective_quality !== "UNVERIFIED"
  );

  const logicalFailures = [...logicalRequestGroups.values()].filter((g) => g.user_visible_failure || g.failed_attempts > 0);
  const totalRawFailedAttempts = [...logicalRequestGroups.values()].reduce((s, g) => s + g.failed_attempts, 0);

  return {
    total_records: records.length,
    authoritative_count: authoritativeRecords.length,
    counts,
    source_availability: sourceAvailability,
    stale_record_ids: [...staleRecordIds],
    duplicate_record_ids: [...duplicateRecordIds],
    conflicting_record_ids: [...conflictingRecordIds],
    partial_record_ids: [...partialRecordIds],
    unverified_record_ids: [...unverifiedRecordIds],
    unknown_service_identities: unknownServiceIdentities,
    missing_identifiers: missingIdentifiers,
    scenario_mismatches: scenarioMismatches,
    logical_request_summary: {
      logical_requests: logicalRequestGroups.size,
      logical_failed_requests: logicalFailures.length,
      raw_failed_attempts: totalRawFailedAttempts,
      retry_amplification_detected: totalRawFailedAttempts > logicalFailures.length,
    },
    trace_completeness: {
      total_traces: (byCategory.traces || []).length,
      logs_with_trace_id: (byCategory.logs || []).filter((l) => Boolean(l.trace_id)).length,
      logs_without_trace_id: (byCategory.logs || []).filter((l) => !l.trace_id).length,
    },
  };
}
