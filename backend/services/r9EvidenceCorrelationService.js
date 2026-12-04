/**
 * R9 Stage 5 — Deterministic Evidence Correlation Engine
 * Builds explainable, traceable relationships across telemetry, traces, requests, configs, and lifecycle events.
 * Strictly separates correlation from causation.
 */

function itemKey(item) {
  return item.id || item.deterministic_key;
}

function secondsBetween(aIso, bIso) {
  if (!aIso || !bIso) return null;
  const a = new Date(aIso).getTime();
  const b = new Date(bIso).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 1000);
}

export function correlateEvidenceRecords(
  items = [],
  { incident, candidateTargets = [] } = {}
) {
  const relationships = [];
  const seenEdge = new Set();

  const addRel = ({
    source,
    target,
    relationshipType,
    matchingCriteria = {},
    timeDiffSec = null,
    strength = "MODERATE",
    explanation,
  }) => {
    if (!source || !target) return;
    const sKey = itemKey(source);
    const tKey = itemKey(target);
    if (!sKey || !tKey || sKey === tKey) return;
    const edgeKey = `${sKey}::${tKey}::${relationshipType}`;
    if (seenEdge.has(edgeKey)) return;
    seenEdge.add(edgeKey);

    relationships.push({
      source_key: sKey,
      target_key: tKey,
      source_evidence_id: source.id || null,
      target_evidence_id: target.id || null,
      relationship_type: relationshipType,
      matching_criteria: matchingCriteria,
      supporting_records: [
        {
          evidence_type: source.evidence_type,
          source_table: source.source_table,
          source_record_id: source.source_record_id,
        },
        {
          evidence_type: target.evidence_type,
          source_table: target.source_table,
          source_record_id: target.source_record_id,
        },
      ],
      time_difference_seconds: timeDiffSec,
      strength,
      explanation,
    });
  };

  const incidentNode = items.find((i) => i.evidence_type === "incident") || null;

  // Exclude explicitly UNRELATED items from incident/service correlation edges (T06)
  const eligible = items.filter((i) => i.relevance_level !== "UNRELATED");

  // 1. TRACE CORRELATION: Parent-child span hierarchy (T02) + Log-to-Trace linking (T03)
  const spansByTrace = new Map();
  for (const item of eligible) {
    if (item.evidence_type === "trace" && item.trace_id) {
      if (!spansByTrace.has(item.trace_id)) spansByTrace.set(item.trace_id, []);
      spansByTrace.get(item.trace_id).push(item);
    }
  }

  for (const [traceId, spans] of spansByTrace.entries()) {
    const bySpanId = new Map();
    for (const sp of spans) {
      const sid = sp.normalized_data?.original_record?.span_id;
      if (sid) bySpanId.set(sid, sp);
    }

    for (const sp of spans) {
      const orig = sp.normalized_data?.original_record || {};
      if (orig.parent_span_id && bySpanId.has(orig.parent_span_id)) {
        const parentNode = bySpanId.get(orig.parent_span_id);
        addRel({
          source: parentNode,
          target: sp,
          relationshipType: "TRACE_HIERARCHY",
          matchingCriteria: {
            trace_id: traceId,
            parent_span_id: orig.parent_span_id,
            child_span_id: orig.span_id,
          },
          strength: "EXACT_IDENTIFIER",
          explanation: `Parent span '${orig.parent_span_id}' invoked child span '${orig.span_id}' inside trace '${traceId}'.`,
        });
      } else if (incidentNode && sp.service_id === incident?.service_id) {
        addRel({
          source: sp,
          target: incidentNode,
          relationshipType: "SERVICE_MATCH",
          matchingCriteria: { trace_id: traceId, service_id: sp.service_id },
          timeDiffSec: secondsBetween(sp.timestamp, incident?.detected_at),
          strength: "VERIFIED_SERVICE_ID",
          explanation: `Root trace span '${orig.span_id || sp.source_record_id}' executed on affected service '${sp.service_name}'.`,
        });
      }
    }
  }

  for (const logItem of eligible) {
    if (logItem.evidence_type !== "log" || !logItem.trace_id) continue;
    const matchingSpans = spansByTrace.get(logItem.trace_id) || [];
    const targetSpan =
      matchingSpans.find((s) => s.service_name === logItem.service_name) || matchingSpans[0];
    if (targetSpan) {
      addRel({
        source: logItem,
        target: targetSpan,
        relationshipType: "LOG_TO_TRACE",
        matchingCriteria: { trace_id: logItem.trace_id, service_name: logItem.service_name },
        timeDiffSec: secondsBetween(logItem.timestamp, targetSpan.timestamp),
        strength: "EXACT_IDENTIFIER",
        explanation: `Log entry shares exact trace_id '${logItem.trace_id}' with trace span '${targetSpan.normalized_data?.original_record?.span_id || targetSpan.source_record_id}'.`,
      });
    }
  }

  // 2. REQUEST CORRELATION: Group retries & logical requests without double-counting (T04)
  const requestsByLogicalId = new Map();
  for (const r of eligible) {
    if (r.evidence_type !== "request" || !r.request_id) continue;
    // Match exact request_id OR logical base before '-attempt-' / ':retry' suffix
    const baseId = String(r.request_id).replace(/[-:_](attempt|retry)[-_]?\d+$/i, "");
    if (!requestsByLogicalId.has(baseId)) requestsByLogicalId.set(baseId, []);
    requestsByLogicalId.get(baseId).push(r);
  }

  const requestGroups = [];
  for (const [logicalId, grp] of requestsByLogicalId.entries()) {
    const sortedGrp = [...grp].sort(
      (a, b) =>
        Number(a.normalized_data?.original_record?.attempt_number || 1) -
        Number(b.normalized_data?.original_record?.attempt_number || 1)
    );
    const rootReq = sortedGrp[0];
    const hasFailures = sortedGrp.some(
      (g) => !["success", "ok", "200"].includes(String(g.normalized_data?.original_record?.outcome || "").toLowerCase())
    );
    requestGroups.push({
      logical_request_id: logicalId,
      total_attempts: sortedGrp.length,
      retry_attempts: sortedGrp.filter((g) => Number(g.normalized_data?.original_record?.attempt_number || 1) > 1).length,
      logical_failure_count: hasFailures ? 1 : 0,
      record_ids: sortedGrp.map((g) => g.source_record_id),
    });
    for (let i = 1; i < sortedGrp.length; i++) {
      addRel({
        source: rootReq,
        target: sortedGrp[i],
        relationshipType: "REQUEST_CORRELATION",
        matchingCriteria: {
          logical_request_id: logicalId,
          attempt_1: rootReq.normalized_data?.original_record?.attempt_number || 1,
          attempt_n: sortedGrp[i].normalized_data?.original_record?.attempt_number || i + 1,
        },
        timeDiffSec: secondsBetween(sortedGrp[i].timestamp, rootReq.timestamp),
        strength: "EXACT_IDENTIFIER",
        explanation: `Retry attempt grouped under logical request '${logicalId}' (counted as 1 logical user request, not multiple).`,
      });
    }
  }

  // 3. TEMPORAL & CONFIGURATION CORRELATION (T05: no causation claim from timing alone)
  if (incidentNode) {
    for (const cr of eligible) {
      if (cr.evidence_type !== "config_revision") continue;
      const orig = cr.normalized_data?.original_record || {};
      const targetMatch = candidateTargets.some(
        (t) => t && (orig.object_name === t || String(orig.path || "").includes(t))
      );
      const diffSec = secondsBetween(incident.detected_at, cr.timestamp);

      if (targetMatch) {
        addRel({
          source: cr,
          target: incidentNode,
          relationshipType: "CONFIG_TO_SERVICE",
          matchingCriteria: {
            object_name: orig.object_name,
            field: orig.field,
            previous_value: orig.previous_value,
            current_value: orig.current_value,
            change_actor_class: orig.is_emergency ? "EMERGENCY" : /seed|demo/i.test(orig.author || "") ? "BASELINE_SEED" : "HUMAN",
          },
          timeDiffSec: diffSec,
          strength: "VERIFIED_TARGET_MATCH",
          explanation: `Config revision '${orig.object_kind}/${orig.object_name}.${orig.field}' (${orig.previous_value} -> ${orig.current_value}) targets incident resource ${diffSec !== null && diffSec >= 0 ? `${Math.round(diffSec / 60)}m before detection` : "around incident timeline"} (correlation only; R2 determines causation).`,
        });
      }

      if (diffSec !== null && Math.abs(diffSec) <= 7200) {
        addRel({
          source: cr,
          target: incidentNode,
          relationshipType: "TEMPORAL_PROXIMITY",
          matchingCriteria: {
            committed_at: cr.timestamp,
            incident_detected_at: incident.detected_at,
            phase: cr.normalized_data?.timeline_phase,
          },
          timeDiffSec: diffSec,
          strength: "TEMPORAL_WINDOW",
          explanation: `Occurred ${diffSec >= 0 ? `${Math.round(diffSec / 60)}m before` : `${Math.round(Math.abs(diffSec) / 60)}m after`} incident detection (temporal correlation does NOT establish causation).`,
        });
      }
    }

    // 4. SERVICE & METRIC CORRELATION (attach representative high-relevance signals to Incident anchor)
    const connectedLogs = eligible
      .filter((i) => i.evidence_type === "log" && i.service_id && i.service_id === incident?.service_id)
      .slice(0, 20);
    for (const l of connectedLogs) {
      addRel({
        source: l,
        target: incidentNode,
        relationshipType: "SERVICE_MATCH",
        matchingCriteria: { service_id: l.service_id, level: l.normalized_data?.severity_or_status },
        timeDiffSec: secondsBetween(l.timestamp, incident.detected_at),
        strength: "VERIFIED_SERVICE_ID",
        explanation: `Log line recorded on affected service '${l.service_name}' during investigation window.`,
      });
    }

    const sloAndMetrics = eligible
      .filter(
        (i) =>
          (i.evidence_type === "slo_evaluation" ||
            (i.evidence_type === "metric" &&
              /error|burn|latency|duration|p95|sli/i.test(
                String(i.normalized_data?.original_record?.metric_name || "")
              ))) &&
          i.service_id === incident?.service_id
      )
      .slice(0, 15);
    for (const m of sloAndMetrics) {
      addRel({
        source: m,
        target: incidentNode,
        relationshipType: "METRIC_TO_WINDOW",
        matchingCriteria: {
          service_id: m.service_id,
          source_table: m.source_table,
          summary: m.normalized_data?.summary,
        },
        timeDiffSec: secondsBetween(m.timestamp, incident.detected_at),
        strength: "TEMPORAL_WINDOW",
        explanation: `Metric/SLO observation for '${m.service_name}' aligned with incident investigation window (non-causal).`,
      });
    }

    const lifecycleItems = eligible.filter(
      (i) => i.evidence_type === "remediation" || i.evidence_type === "verification"
    );
    for (const lc of lifecycleItems) {
      addRel({
        source: incidentNode,
        target: lc,
        relationshipType: "LIFECYCLE_LINK",
        matchingCriteria: { incident_id: incident.id, source_table: lc.source_table },
        timeDiffSec: secondsBetween(lc.timestamp, incident.detected_at),
        strength: "EXACT_IDENTIFIER",
        explanation: `Incident lifecycle record (${lc.evidence_type}: ${lc.normalized_data?.severity_or_status}).`,
      });
    }
  }

  // 5. CONFLICTING OBSERVATIONS CORRELATION (T09)
  const conflictingItems = eligible.filter((i) => i.validation_status === "CONFLICTING");
  if (conflictingItems.length >= 2) {
    for (let i = 1; i < conflictingItems.length; i++) {
      addRel({
        source: conflictingItems[0],
        target: conflictingItems[i],
        relationshipType: "CONFLICTING_OBSERVATION",
        matchingCriteria: {
          source_a: conflictingItems[0].source_table,
          source_b: conflictingItems[i].source_table,
        },
        timeDiffSec: secondsBetween(conflictingItems[i].timestamp, conflictingItems[0].timestamp),
        strength: "CONFLICT_SIGNAL",
        explanation: `Conflicting health observations between '${conflictingItems[0].source_table}' and '${conflictingItems[i].source_table}' preserved for review.`,
      });
    }
  }

  // Chronological timeline: valid timestamps ordered ASC; missing timestamps placed in UNKNOWN_TIMESTAMP bucket (T19)
  const orderedTimeline = [
    ...items
      .filter((i) => i.timestamp !== null)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()),
    ...items.filter((i) => i.timestamp === null),
  ].map((i) => ({
    id: i.id || null,
    deterministic_key: i.deterministic_key,
    evidence_type: i.evidence_type,
    source_table: i.source_table,
    source_record_id: i.source_record_id,
    service_name: i.service_name,
    timestamp: i.timestamp,
    timeline_phase: i.normalized_data?.timeline_phase || "UNKNOWN_TIMESTAMP",
    severity_or_status: i.normalized_data?.severity_or_status,
    summary: i.normalized_data?.summary,
    relevance_level: i.relevance_level,
    validation_status: i.validation_status,
    trace_id: i.trace_id,
  }));

  return {
    relationships,
    correlation_count: relationships.length,
    request_groups: requestGroups,
    logical_failed_requests_deduped: requestGroups.reduce((s, g) => s + g.logical_failure_count, 0),
    timeline: orderedTimeline,
  };
}
