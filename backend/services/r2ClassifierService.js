/**
 * Deterministic failure mechanism classification and configuration candidate analysis.
 */

export const FAILURE_MECHANISMS = {
  POOL_OVERFLOW: "connection_pool_overflow",
  HOST_EJECTION: "host_ejection",
  DEADLINE_EXCEEDED: "deadline_exceeded",
  UPSTREAM_APP_ERROR: "upstream_application_error",
  MESH_RATE_LIMIT: "mesh_rate_limit_shedding",
};

function textMatches(text, patterns) {
  const lower = String(text || "").toLowerCase();
  return patterns.some((p) => lower.includes(p));
}

export function classifyFailureMechanism(evidence) {
  const { logs = [], traces = [], metrics = [], latency_analysis = null } = evidence;
  const matched = {
    [FAILURE_MECHANISMS.POOL_OVERFLOW]: [],
    [FAILURE_MECHANISMS.HOST_EJECTION]: [],
    [FAILURE_MECHANISMS.DEADLINE_EXCEEDED]: [],
    [FAILURE_MECHANISMS.UPSTREAM_APP_ERROR]: [],
    [FAILURE_MECHANISMS.MESH_RATE_LIMIT]: [],
  };

  for (const log of logs) {
    const msg = log.message || "";
    if (textMatches(msg, ["connection pool", "pool overflow", "pool exhausted", "acquire connection", "max_connections", "upstream_reset_before_response_started"])) {
      matched[FAILURE_MECHANISMS.POOL_OVERFLOW].push(log.id);
    }
    if (textMatches(msg, ["ejected", "outlier_detection", "outlier detection", "host_ejection", "unhealthy endpoint"])) {
      matched[FAILURE_MECHANISMS.HOST_EJECTION].push(log.id);
    }
    if (textMatches(msg, ["deadline exceeded", "upstream request timeout", "context deadline", "timed out", "etimedout"])) {
      matched[FAILURE_MECHANISMS.DEADLINE_EXCEEDED].push(log.id);
    }
    if (textMatches(msg, ["x-envoy-ratelimited", "local_rate_limit", "rate limit", "429", "too many requests"])) {
      matched[FAILURE_MECHANISMS.MESH_RATE_LIMIT].push(log.id);
    }
    if (textMatches(msg, ["exception", "traceback", "unhandled", "nullpointer", "typeerror", "application error", "500 internal", "500 ", "503 "]) || String(log.level || "").toUpperCase() === "ERROR") {
      matched[FAILURE_MECHANISMS.UPSTREAM_APP_ERROR].push(log.id);
    }
  }

  for (const span of traces) {
    const attrs = JSON.stringify(span.attributes || {}).toLowerCase();
    const status = String(span.status_code || "").toLowerCase();
    const httpStatus = Number(span.attributes?.http_status || span.attributes?.["http.status_code"] || 0);
    const respFlag = String(span.attributes?.response_flag || span.attributes?.["envoy.response_flags"] || "").toUpperCase();

    if (respFlag === "UO" || textMatches(attrs, ["pool", "connection_acquire", "max_connections", "circuit_breaker"])) {
      matched[FAILURE_MECHANISMS.POOL_OVERFLOW].push(span.id);
    }
    if (respFlag === "UH" || textMatches(attrs, ["ejected", "outlier"])) {
      matched[FAILURE_MECHANISMS.HOST_EJECTION].push(span.id);
    }
    if (respFlag === "UT" || respFlag === "DT" || textMatches(attrs, ["deadline", "timeout"]) || status === "deadline_exceeded" || httpStatus === 504) {
      matched[FAILURE_MECHANISMS.DEADLINE_EXCEEDED].push(span.id);
    }
    if (respFlag === "RL" || httpStatus === 429 || textMatches(attrs, ["429", "ratelimited", "rate_limit"])) {
      matched[FAILURE_MECHANISMS.MESH_RATE_LIMIT].push(span.id);
    }
    if (httpStatus >= 500 || status === "error" || textMatches(attrs, ["exception", "stacktrace", "app_error"])) {
      matched[FAILURE_MECHANISMS.UPSTREAM_APP_ERROR].push(span.id);
    }
  }

  for (const m of metrics) {
    const name = String(m.metric_name || "").toLowerCase();
    const val = Number(m.value || 0);
    if (name.includes("latency") && val > 300) {
      matched[FAILURE_MECHANISMS.DEADLINE_EXCEEDED].push(m.id);
    }
    if ((name.includes("5xx") || name.includes("error")) && val > 0) {
      matched[FAILURE_MECHANISMS.UPSTREAM_APP_ERROR].push(m.id);
    }
  }

  if (latency_analysis?.latency_spike_detected && metrics[0]?.id) {
    matched[FAILURE_MECHANISMS.DEADLINE_EXCEEDED].push(metrics[0].id);
  }

  const ranked = Object.entries(matched)
    .map(([mechanism, ids]) => {
      const uniqueIds = [...new Set(ids)];
      const count = uniqueIds.length;
      const confidence = count >= 4 ? "HIGH" : count >= 2 ? "MEDIUM" : "LOW";
      return {
        mechanism,
        evidence_ids: uniqueIds,
        supporting_evidence_ids: uniqueIds,
        contradicting_evidence_ids: [],
        count,
        confidence,
      };
    })
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);

  if (ranked.length === 0) {
    return {
      mechanism: null,
      evidence_ids: [],
      ambiguous: true,
      ambiguity_reason: `No deterministic failure patterns matched across ${logs.length} logs, ${traces.length} traces, and ${metrics.length} metrics.`,
      candidates: [],
    };
  }

  const ambiguous = ranked.length > 1 && ranked[0].count === ranked[1].count;
  return {
    mechanism: ambiguous ? null : ranked[0].mechanism,
    evidence_ids: ranked[0].evidence_ids,
    ambiguous,
    ambiguity_reason: ambiguous
      ? `Tie between ${ranked[0].mechanism} and ${ranked[1].mechanism} (${ranked[0].count} matching evidence records each).`
      : null,
    candidates: ranked,
  };
}

export function analyzeConfigCandidates(evidence, mechanismResult, incident) {
  const revisions = evidence.config_revisions || [];
  const detectedMs = new Date(incident.detected_at).getTime();
  const mechanism = mechanismResult.mechanism;

  const keywordsByMechanism = {
    [FAILURE_MECHANISMS.POOL_OVERFLOW]: ["pool", "connection", "max_connections", "circuit_breaker", "max_pending"],
    [FAILURE_MECHANISMS.HOST_EJECTION]: ["outlier", "ejection", "consecutive_5xx", "base_ejection"],
    [FAILURE_MECHANISMS.DEADLINE_EXCEEDED]: ["timeout", "deadline", "request_timeout"],
    [FAILURE_MECHANISMS.MESH_RATE_LIMIT]: ["rate_limit", "ratelimit", "tokens_per_fill", "max_tokens"],
    [FAILURE_MECHANISMS.UPSTREAM_APP_ERROR]: ["image", "version", "deploy", "env", "feature_flag"],
  };

  const keywords = keywordsByMechanism[mechanism] || [];

  return revisions.map((rev) => {
    const committedMs = new Date(rev.committed_at).getTime();
    const deltaMinutes = Math.round((detectedMs - committedMs) / 60000);
    const fieldText = `${rev.object_kind} ${rev.object_name} ${rev.field} ${rev.message}`.toLowerCase();
    const technicalMatch = keywords.some((k) => fieldText.includes(k));
    const temporalValid = committedMs <= detectedMs;

    let score = 0;
    if (technicalMatch) score += 50;
    if (temporalValid && deltaMinutes >= 0 && deltaMinutes <= 120) score += 20;
    if (rev.is_emergency) score += 10;

    return {
      ...rev,
      temporal_valid: temporalValid,
      minutes_before_incident: deltaMinutes,
      technical_match: technicalMatch,
      score,
      selected: technicalMatch && temporalValid,
      exclusion_reason: !temporalValid
        ? "Committed after incident detection"
        : !technicalMatch
        ? "Unrelated field/configuration change"
        : null,
    };
  }).sort((a, b) => b.score - a.score);
}
