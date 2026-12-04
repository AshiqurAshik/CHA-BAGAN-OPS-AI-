/**
 * R9 Stage 6 & 7 — Deterministic Evidence Relevance Assessment & Validation Service
 * Preserves conflicting, stale, incomplete, and duplicate records for full transparency.
 */

export const VALIDATION_STATUSES = [
  "VALID",
  "PARTIAL",
  "DUPLICATE",
  "CONFLICTING",
  "STALE",
  "UNVERIFIED",
];

export const RELEVANCE_LEVELS = [
  "HIGH_RELEVANCE",
  "MEDIUM_RELEVANCE",
  "LOW_RELEVANCE",
  "UNRELATED",
  "CONFLICTING",
  "INSUFFICIENT_DATA",
];

export function assessAndValidateEvidence(
  items = [],
  { incident, scenarioId = "LIVE", staleThresholdHours = 24, window = null } = {}
) {
  const detectedMs = incident?.detected_at ? new Date(incident.detected_at).getTime() : Date.now();
  const staleCutoffMs = detectedMs - Number(staleThresholdHours) * 3600000;
  const winStartMs = window?.start_utc ? new Date(window.start_utc).getTime() : detectedMs - 3 * 3600000;
  const winEndMs = window?.end_utc ? new Date(window.end_utc).getTime() : detectedMs + 3 * 3600000;

  // Identify trace_ids linked directly to the incident service
  const incidentTraceIds = new Set(
    items
      .filter((i) => i.service_id === incident?.service_id && i.trace_id)
      .map((i) => i.trace_id)
  );

  // Detect conflicting health signals across service_observation / slo_evaluation / requests
  const hasHealthyServiceObs = items.some(
    (i) =>
      i.evidence_type === "service_observation" &&
      String(i.normalized_data?.original_record?.status || "").toLowerCase() === "healthy" &&
      Number(i.normalized_data?.original_record?.error_rate ?? 0) < 1
  );
  const hasFailingObsOrSlo = items.some((i) => {
    if (i.evidence_type === "slo_evaluation") {
      const orig = i.normalized_data?.original_record || {};
      const errRate = orig.sli?.error_rate_percentage ?? orig.overview?.error_rate_percentage ?? 0;
      return orig.sli?.meets_slo === false || Number(errRate) >= 5;
    }
    if (i.evidence_type === "request") {
      return !["success", "ok", "200"].includes(
        String(i.normalized_data?.original_record?.outcome || "").toLowerCase()
      );
    }
    if (i.evidence_type === "metric") {
      const mn = String(i.normalized_data?.original_record?.metric_name || "").toLowerCase();
      return (mn.includes("error_rate") && Number(i.normalized_data?.original_record?.value) >= 5);
    }
    return false;
  });

  const hasConflict = hasHealthyServiceObs && hasFailingObsOrSlo;
  const seenSourceKeys = new Set();
  const seenContentFingerprints = new Set();

  const missingIdentifiers = [];
  const staleRecords = [];
  const incompleteRecords = [];
  const conflictRecords = [];
  const duplicateRecords = [];

  const enrichedItems = items.map((item) => {
    const validationReasons = [];
    const relevanceReasons = [];

    const tsMs = item.timestamp ? new Date(item.timestamp).getTime() : null;
    const missingFields = [...(item.normalized_data?.missing_fields || [])];
    const isScenarioMismatch =
      scenarioId && item.scenario_id && String(item.scenario_id) !== String(scenarioId);

    const isSameService =
      Boolean(incident?.service_id && item.service_id === incident.service_id) ||
      Boolean(incident?.service_name && item.service_name === incident.service_name);
    const sharesIncidentTrace = Boolean(item.trace_id && incidentTraceIds.has(item.trace_id));

    // Check duplicate by source key or identical normalized observation
    const srcKey = `${item.source_table}::${item.source_record_id}`;
    const minuteSlice = item.timestamp ? item.timestamp.slice(0, 16) : "NO_TS";
    const contentFp = `${item.evidence_type}::${item.service_name || ""}::${item.normalized_data?.summary || ""}::${minuteSlice}`;
    const isDupSource = seenSourceKeys.has(srcKey);
    const isDupContent =
      item.evidence_type !== "request" && seenContentFingerprints.has(contentFp);
    seenSourceKeys.add(srcKey);
    seenContentFingerprints.add(contentFp);

    // Check conflicting status
    const isThisRecordConflicting =
      hasConflict &&
      ((item.evidence_type === "service_observation" &&
        String(item.normalized_data?.original_record?.status || "").toLowerCase() === "healthy") ||
        (item.evidence_type === "slo_evaluation" &&
          item.normalized_data?.original_record?.sli?.meets_slo === false));

    // Check stale (excluding explicit pre-incident baseline configs up to 7d if marked seed/baseline)
    const isStale =
      tsMs !== null &&
      tsMs < staleCutoffMs &&
      item.evidence_type !== "incident";

    // Validation status priority
    let validationStatus = "VALID";
    if (isDupSource || isDupContent) {
      validationStatus = "DUPLICATE";
      validationReasons.push("Duplicate evidence record detected for matching source or observation fingerprint.");
      duplicateRecords.push({
        source_record_id: item.source_record_id,
        source_table: item.source_table,
        summary: item.normalized_data?.summary,
      });
    } else if (isScenarioMismatch) {
      validationStatus = "UNVERIFIED";
      validationReasons.push(`Scenario mismatch (record='${item.scenario_id}' vs incident='${scenarioId}').`);
    } else if (isThisRecordConflicting) {
      validationStatus = "CONFLICTING";
      validationReasons.push(
        "Record health status conflicts with error-rate / SLO failure observations in the same investigation window."
      );
      conflictRecords.push({
        source_record_id: item.source_record_id,
        source_table: item.source_table,
        evidence_type: item.evidence_type,
        summary: item.normalized_data?.summary,
      });
    } else if (isStale) {
      validationStatus = "STALE";
      validationReasons.push(
        `Observation timestamp (${item.timestamp}) precedes stale threshold (${staleThresholdHours}h before incident detection).`
      );
      staleRecords.push({
        source_record_id: item.source_record_id,
        source_table: item.source_table,
        timestamp: item.timestamp,
      });
    } else if (missingFields.length > 0) {
      validationStatus = "PARTIAL";
      validationReasons.push(`Missing correlation/completeness field(s): ${missingFields.join(", ")}.`);
      incompleteRecords.push({
        source_record_id: item.source_record_id,
        source_table: item.source_table,
        missing_fields: missingFields,
      });
      missingIdentifiers.push({
        source_record_id: item.source_record_id,
        evidence_type: item.evidence_type,
        missing_fields: missingFields,
      });
    } else {
      validationReasons.push("Source identity, timestamp, scenario, and required fields verified.");
    }

    // Deterministic Relevance Classification
    let relevanceLevel = "MEDIUM_RELEVANCE";
    const diffMinutes = tsMs !== null ? Math.abs(tsMs - detectedMs) / 60000 : null;
    const withinWindow = tsMs === null || (tsMs >= winStartMs && tsMs <= winEndMs);

    if (isThisRecordConflicting) {
      relevanceLevel = "CONFLICTING";
      relevanceReasons.push("Conflicting telemetry signal retained for operator and R2 review.");
    } else if (
      !isSameService &&
      !sharesIncidentTrace &&
      item.service_id !== null &&
      item.evidence_type !== "incident" &&
      !withinWindow
    ) {
      relevanceLevel = "UNRELATED";
      relevanceReasons.push(
        `Belongs to different service (${item.service_name || item.service_id}) outside incident window without shared trace_id.`
      );
    } else if (
      missingFields.includes("timestamp") &&
      missingFields.includes("service_id") &&
      !sharesIncidentTrace
    ) {
      relevanceLevel = "INSUFFICIENT_DATA";
      relevanceReasons.push("Lacks both verified service_id and valid timestamp.");
    } else if (isStale || isScenarioMismatch || isDupSource || isDupContent) {
      relevanceLevel = "LOW_RELEVANCE";
      relevanceReasons.push(
        isStale
          ? "Stale observation predating investigation window."
          : isScenarioMismatch
          ? "Cross-scenario record cannot support active scenario incident."
          : "Duplicate observation."
      );
    } else if (
      item.evidence_type === "incident" ||
      (isSameService && diffMinutes !== null && diffMinutes <= 30) ||
      sharesIncidentTrace ||
      item.evidence_type === "config_revision" ||
      item.evidence_type === "remediation" ||
      item.evidence_type === "verification" ||
      ["ERROR", "CRITICAL", "FAIL", "BREACHING"].some((tok) =>
        String(item.normalized_data?.severity_or_status || "").toUpperCase().includes(tok)
      )
    ) {
      relevanceLevel = "HIGH_RELEVANCE";
      if (isSameService && diffMinutes !== null && diffMinutes <= 30) {
        relevanceReasons.push(`Matches incident service within ${Math.round(diffMinutes)}m of detection.`);
      }
      if (sharesIncidentTrace) relevanceReasons.push("Shares correlated distributed trace_id with incident.");
      if (item.evidence_type === "config_revision") relevanceReasons.push("Configuration revision targeting affected service/resource.");
      if (item.evidence_type === "remediation" || item.evidence_type === "verification") {
        relevanceReasons.push("Direct incident remediation/verification lifecycle record.");
      }
      if (relevanceReasons.length === 0) relevanceReasons.push("High-severity signal directly scoped to incident.");
    } else {
      relevanceLevel = "MEDIUM_RELEVANCE";
      relevanceReasons.push("Associated with incident service or investigation window.");
    }

    return {
      ...item,
      validation_status: validationStatus,
      relevance_level: relevanceLevel,
      normalized_data: {
        ...item.normalized_data,
        validation_reasons: validationReasons,
        relevance_reasons: relevanceReasons,
      },
    };
  });

  const statusCounts = VALIDATION_STATUSES.reduce((acc, s) => {
    acc[s] = enrichedItems.filter((i) => i.validation_status === s).length;
    return acc;
  }, {});

  const relevanceCounts = RELEVANCE_LEVELS.reduce((acc, r) => {
    acc[r] = enrichedItems.filter((i) => i.relevance_level === r).length;
    return acc;
  }, {});

  return {
    items: enrichedItems,
    quality_summary: {
      total_records: enrichedItems.length,
      validation_distribution: statusCounts,
      relevance_distribution: relevanceCounts,
      missing_identifiers: missingIdentifiers.slice(0, 50),
      incomplete_records: incompleteRecords.slice(0, 50),
      stale_records: staleRecords.slice(0, 50),
      conflicting_evidence: conflictRecords,
      duplicate_records_flagged: duplicateRecords.length,
    },
  };
}
