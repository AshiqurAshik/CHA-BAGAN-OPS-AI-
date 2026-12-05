import { extractLogicalRequestKey } from "./r10EvidenceService.js";

const MATRIX_CATEGORIES = ["metrics", "logs", "traces", "config", "requests", "slo"];

const HYPOTHESIS_TEMPLATES = {
  configuration_regression: {
    hypothesis_key: "configuration_regression",
    hypothesis_name: "Configuration Regression on Affected Service",
    failure_mechanism: "configuration_regression",
    hypothesis_description:
      "A pre-incident configuration change on the affected service or its runtime pool/timeout settings directly degraded request handling.",
    expected_symptoms: [
      "Pre-incident config revision targeting the affected service or its pool/gateway object",
      "Latency or error-rate spike following the configuration change timestamp",
      "Logs or traces reflecting the changed parameter behavior",
    ],
    required_evidence: ["config", "metrics", "logs", "traces"],
    log_patterns: ["pool", "timeout", "max_connections", "503", "config", "limit", "rejected"],
    trace_patterns: ["pool", "acquire", "timeout", "error", "503"],
    metric_patterns: ["error", "latency", "p95", "pool", "saturation", "503"],
    config_fields: ["max_connections", "pool_size", "timeout", "rate_limit", "circuit_breaker", "max_pending_requests"],
  },
  connection_pool_exhaustion: {
    hypothesis_key: "connection_pool_exhaustion",
    hypothesis_name: "Database / Downstream Connection-Pool Exhaustion",
    failure_mechanism: "connection_pool_overflow",
    hypothesis_description:
      "Exhaustion of downstream or database connection pool capacity caused queueing, elevated latency, and 503/timeout failures.",
    expected_symptoms: [
      "Connection pool saturation or elevated p95/p99 latency in metrics",
      "Logs citing pool exhaustion, acquire timeouts, or upstream_reset",
      "Slow or failed database/downstream child spans in distributed traces",
    ],
    required_evidence: ["metrics", "logs", "traces"],
    log_patterns: ["connection pool", "pool overflow", "pool exhausted", "acquire connection", "max_connections", "upstream_reset"],
    trace_patterns: ["pool", "connection_acquire", "db", "ledger", "timeout", "503"],
    metric_patterns: ["pool", "saturation", "p95", "p99", "latency", "error_rate"],
    config_fields: ["max_connections", "pool_size", "max_pending_requests"],
  },
  upstream_dependency_failure: {
    hypothesis_key: "upstream_dependency_failure",
    hypothesis_name: "Upstream / Downstream Dependency Failure",
    failure_mechanism: "upstream_application_error",
    hypothesis_description:
      "Failures or latency in an upstream/downstream dependency propagated along the request call path into the affected service.",
    expected_symptoms: [
      "Failed child spans on dependency services in distributed traces",
      "Dependency error or 5xx/upstream failure messages in logs",
      "Service observations showing dependency degradation",
    ],
    required_evidence: ["traces", "logs", "service_health"],
    log_patterns: ["upstream", "dependency", "downstream", "502", "503", "connection refused", "ledger"],
    trace_patterns: ["error", "502", "503", "upstream", "dependency"],
    metric_patterns: ["error_rate", "5xx", "latency"],
    config_fields: [],
  },
  deadline_exceeded: {
    hypothesis_key: "deadline_exceeded",
    hypothesis_name: "Request Timeout / Deadline Exhaustion",
    failure_mechanism: "deadline_exceeded",
    hypothesis_description:
      "Requests exceeded configured RPC/HTTP deadlines before downstream dependencies could complete.",
    expected_symptoms: [
      "p95/p99 latency breaching threshold before or alongside 504/timeout errors",
      "Logs containing deadline exceeded or request timeout",
      "Traces showing DEADLINE_EXCEEDED or long-duration spans",
    ],
    required_evidence: ["metrics", "logs", "traces"],
    log_patterns: ["deadline exceeded", "timed out", "etimedout", "upstream request timeout", "504"],
    trace_patterns: ["deadline", "timeout", "deadline_exceeded"],
    metric_patterns: ["p95", "p99", "latency", "duration"],
    config_fields: ["timeout", "request_timeout", "per_try_timeout"],
  },
  retry_amplification: {
    hypothesis_key: "retry_amplification",
    hypothesis_name: "Retry Amplification Overload",
    failure_mechanism: "retry_amplification",
    hypothesis_description:
      "Aggressive client or mesh retries multiplied internal request volume during partial degradation, amplifying saturation.",
    expected_symptoms: [
      "Multiple internal retry attempts sharing the same logical request ID",
      "Internal error volume higher than distinct logical user failures",
    ],
    required_evidence: ["requests", "metrics", "traces"],
    log_patterns: ["retry", "attempt", "backoff", "amplification"],
    trace_patterns: ["retry", "attempt"],
    metric_patterns: ["request", "throughput", "error_rate", "saturation"],
    config_fields: ["retry", "max_retries"],
  },
  mesh_rate_limit: {
    hypothesis_key: "mesh_rate_limit",
    hypothesis_name: "Service-Mesh Rate Limiting / Shedding",
    failure_mechanism: "mesh_rate_limit_shedding",
    hypothesis_description:
      "Envoy or gateway rate-limiting rules rejected incoming traffic with HTTP 429 / shedding headers.",
    expected_symptoms: [
      "HTTP 429 or x-envoy-ratelimited entries in logs or requests",
      "Rate-limit spans or gateway shedding metrics",
    ],
    required_evidence: ["logs", "requests", "metrics"],
    log_patterns: ["429", "ratelimited", "rate limit", "too many requests", "local_rate_limit"],
    trace_patterns: ["429", "ratelimited", "rate_limit"],
    metric_patterns: ["429", "rate_limit"],
    config_fields: ["rate_limit", "tokens_per_fill"],
  },
  service_or_pod_failure: {
    hypothesis_key: "service_or_pod_failure",
    hypothesis_name: "Service Instance / Replica Crash or Ejection",
    failure_mechanism: "host_ejection",
    hypothesis_description:
      "Unhealthy replica crashes, OOM kills, or mesh outlier ejection reduced healthy capacity.",
    expected_symptoms: [
      "Outlier ejection, pod crash, or unhealthy endpoint logs",
      "Degraded service observations",
    ],
    required_evidence: ["service_health", "logs", "metrics"],
    log_patterns: ["ejected", "outlier", "crash", "oom", "unhealthy endpoint", "pod"],
    trace_patterns: ["ejected", "outlier"],
    metric_patterns: ["error_rate", "availability"],
    config_fields: ["outlier_detection"],
  },
  application_exception: {
    hypothesis_key: "application_exception",
    hypothesis_name: "Application-Level Exception / Code Defect",
    failure_mechanism: "upstream_application_error",
    hypothesis_description:
      "Unhandled runtime exceptions in application code caused HTTP 500/503 responses.",
    expected_symptoms: [
      "Stack traces, TypeError, NullPointer, or unhandled exception logs",
      "Error spans inside the application service itself",
    ],
    required_evidence: ["logs", "traces"],
    log_patterns: ["exception", "traceback", "unhandled", "typeerror", "nullpointer", "500 internal"],
    trace_patterns: ["exception", "stacktrace", "app_error"],
    metric_patterns: ["500", "error_rate"],
    config_fields: [],
  },
};

function recordText(rec) {
  return JSON.stringify(rec.normalized_data || {}).toLowerCase();
}

function matchesAny(text, patterns) {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((p) => text.includes(p));
}

function isUsable(rec) {
  const q = rec._effective_quality || rec.validation_status || "VALID";
  return q !== "STALE" && q !== "DUPLICATE" && q !== "UNVERIFIED";
}

function makeEvidenceRef(rec, sourceCategory, interpretation, explanation) {
  return {
    evidence_id: rec.id,
    source_table: rec.source_table,
    source_record_id: rec.source_record_id,
    evidence_type: rec.evidence_type,
    source_category: sourceCategory,
    service_name: rec.service_name || null,
    timestamp: rec.timestamp || null,
    validation_status: rec._effective_quality || rec.validation_status || "VALID",
    interpretation,
    explanation,
  };
}

function isTargetRelevantConfig(rec, incident) {
  const raw = rec.normalized_data?.raw || rec.normalized_data || {};
  const objName = String(raw.object_name || rec.normalized_data?.object_name || "").toLowerCase();
  const targetSvc = String(incident.service_name || "").toLowerCase();
  const svcPrefix = targetSvc.split("-")[0];
  if (rec.service_id && incident.service_id && rec.service_id === incident.service_id) return true;
  if (rec.service_name && rec.service_name.toLowerCase() === targetSvc) return true;
  if (objName && (objName.includes(targetSvc) || (svcPrefix && objName.includes(svcPrefix)))) return true;
  return false;
}

/**
 * R10.4 — Deterministic Root-Cause Hypothesis Generation
 */
export function generateCandidateHypotheses(incident, evidenceBundle, qualityReport, r2Attribution = null) {
  const { by_category: byCat } = evidenceBundle;
  const usableRecords = evidenceBundle.records.filter(isUsable);
  const allText = usableRecords.map(recordText).join("\n");
  const candidateKeys = new Set();

  // Config-driven candidates
  const usableConfigs = (byCat.config || []).filter(isUsable);
  if (usableConfigs.some((c) => isTargetRelevantConfig(c, incident))) {
    candidateKeys.add("configuration_regression");
  }

  // Signal-driven candidates
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.connection_pool_exhaustion.log_patterns) || allText.includes("pool")) {
    candidateKeys.add("connection_pool_exhaustion");
  }
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.deadline_exceeded.log_patterns) || allText.includes("latency")) {
    candidateKeys.add("deadline_exceeded");
  }
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.upstream_dependency_failure.log_patterns) || (byCat.traces || []).some((t) => t.service_name && t.service_name !== incident.service_name)) {
    candidateKeys.add("upstream_dependency_failure");
  }
  if (qualityReport.logical_request_summary?.retry_amplification_detected || matchesAny(allText, ["retry", "attempt"])) {
    candidateKeys.add("retry_amplification");
  }
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.mesh_rate_limit.log_patterns)) {
    candidateKeys.add("mesh_rate_limit");
  }
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.service_or_pod_failure.log_patterns)) {
    candidateKeys.add("service_or_pod_failure");
  }
  if (matchesAny(allText, HYPOTHESIS_TEMPLATES.application_exception.log_patterns)) {
    candidateKeys.add("application_exception");
  }

  // Incorporate R2 proposed mechanism if present
  const r2Mech = r2Attribution?.validated_attribution?.failure_mechanism || r2Attribution?.deterministic_mechanism?.mechanism;
  if (r2Mech === "connection_pool_overflow") candidateKeys.add("connection_pool_exhaustion");
  if (r2Mech === "host_ejection") candidateKeys.add("service_or_pod_failure");
  if (r2Mech === "deadline_exceeded") candidateKeys.add("deadline_exceeded");
  if (r2Mech === "upstream_application_error") candidateKeys.add("application_exception");
  if (r2Mech === "mesh_rate_limit_shedding") candidateKeys.add("mesh_rate_limit");

  // Always ensure at least 2 competing hypotheses when evidence exists, or unknown fallback when empty
  if (candidateKeys.size === 0) {
    if (usableRecords.length > 0) {
      candidateKeys.add("upstream_dependency_failure");
      candidateKeys.add("connection_pool_exhaustion");
    }
  } else if (candidateKeys.size === 1) {
    if (!candidateKeys.has("upstream_dependency_failure")) candidateKeys.add("upstream_dependency_failure");
    else candidateKeys.add("deadline_exceeded");
  }

  const hypotheses = [];
  for (const key of candidateKeys) {
    const tpl = HYPOTHESIS_TEMPLATES[key];
    if (!tpl) continue;
    const available = tpl.required_evidence.filter((cat) => (byCat[cat] || []).some(isUsable));
    const missing = tpl.required_evidence.filter((cat) => !available.includes(cat));
    hypotheses.push({
      ...tpl,
      affected_component: incident.service_name || "unknown-service",
      available_evidence_categories: available,
      missing_evidence: missing,
      is_ai_suggested: false,
    });
  }

  // Explicitly evaluate unrelated recent config changes if present (prevents recency bias - T04)
  const unrelatedConfigs = usableConfigs.filter((c) => !isTargetRelevantConfig(c, incident));
  if (unrelatedConfigs.length > 0) {
    const raw = unrelatedConfigs[0].normalized_data?.raw || unrelatedConfigs[0].normalized_data || {};
    hypotheses.push({
      hypothesis_key: "unrelated_config_change",
      hypothesis_name: `Recent Config Change on Unrelated Target (${raw.object_name || unrelatedConfigs[0].service_name || "other"})`,
      affected_component: unrelatedConfigs[0].service_name || raw.object_name || "unrelated-service",
      failure_mechanism: "unrelated_configuration_change",
      hypothesis_description:
        "Evaluates whether a recent configuration revision on a different service/object caused the incident.",
      expected_symptoms: ["Configuration target matches affected service or its direct dependency"],
      required_evidence: ["config", "traces", "logs"],
      available_evidence_categories: ["config"].filter((cat) => (byCat[cat] || []).some(isUsable)),
      missing_evidence: [],
      is_ai_suggested: false,
      _unrelated_config_records: unrelatedConfigs,
    });
  }

  if (hypotheses.length === 0) {
    hypotheses.push({
      hypothesis_key: "unknown_external_failure",
      hypothesis_name: "Unknown or External Dependency Failure",
      affected_component: incident.service_name || "unknown-service",
      failure_mechanism: "unknown",
      hypothesis_description: "Insufficient authoritative telemetry to establish a specific technical mechanism.",
      expected_symptoms: ["Correlated metrics, logs, and traces during the incident window"],
      required_evidence: ["metrics", "logs", "traces"],
      available_evidence_categories: [],
      missing_evidence: ["metrics", "logs", "traces"],
      is_ai_suggested: false,
    });
  }

  return hypotheses;
}

/**
 * R10.5 + Section 5 + Section 6:
 * Evaluates each hypothesis across independent source categories, builds supporting vs contradicting
 * evidence groups (never double-counting duplicates/retries), and validates cross-source consistency.
 */
export function evaluateHypothesesMultiSource(hypotheses, incident, evidenceBundle, qualityReport) {
  const { by_category: byCat, relationships } = evidenceBundle;
  const detectedMs = incident.detected_at ? new Date(incident.detected_at).getTime() : Date.now();
  const seenSupportingKeys = new Map(); // dedup independent observations

  return hypotheses.map((hyp) => {
    const supporting = [];
    const contradicting = [];
    const neutral = [];
    const missing = [...(hyp.missing_evidence || [])];
    const matrixCells = Object.fromEntries(MATRIX_CATEGORIES.map((c) => [c, "MISSING"]));
    const supportingCategories = new Set();
    const contradictingCategories = new Set();

    const addSupport = (rec, cat, explanation) => {
      const dedupKey =
        rec.evidence_type === "request"
          ? `req::${extractLogicalRequestKey(rec.request_id || rec.source_record_id)}`
          : `${rec.source_table}::${rec.source_record_id}`;
      if (!seenSupportingKeys.has(hyp.hypothesis_key)) seenSupportingKeys.set(hyp.hypothesis_key, new Set());
      const hypSeen = seenSupportingKeys.get(hyp.hypothesis_key);
      if (hypSeen.has(dedupKey)) return;
      hypSeen.add(dedupKey);
      supporting.push(makeEvidenceRef(rec, cat, "SUPPORTS", explanation));
      supportingCategories.add(cat);
    };

    const addContradict = (rec, cat, explanation) => {
      contradicting.push(makeEvidenceRef(rec, cat, "CONTRADICTS", explanation));
      contradictingCategories.add(cat);
    };

    // A. Metrics evaluation
    const usableMetrics = (byCat.metrics || []).filter(isUsable);
    if (usableMetrics.length > 0) {
      let matchedMetric = false;
      for (const m of usableMetrics) {
        const txt = recordText(m);
        const val = Number(m.normalized_data?.metric_value ?? m.normalized_data?.raw?.metric_value ?? 0);
        const name = String(m.normalized_data?.metric_name || m.normalized_data?.raw?.metric_name || "").toLowerCase();
        if (
          hyp.hypothesis_key !== "unrelated_config_change" &&
          (matchesAny(txt, hyp.metric_patterns || []) || (name.includes("error") && val > 0) || (name.includes("latency") && val > 200))
        ) {
          addSupport(m, "metrics", `Metric '${name || "telemetry"}' (${val}) aligns with ${hyp.hypothesis_name}.`);
          matchedMetric = true;
        }
      }
      matrixCells.metrics = matchedMetric ? "SUPPORTS" : "NEUTRAL";
    }

    // B. Logs evaluation
    const usableLogs = (byCat.logs || []).filter(isUsable);
    if (usableLogs.length > 0) {
      let matchedLog = false;
      let otherMechanismLog = false;
      for (const l of usableLogs) {
        const txt = recordText(l);
        if (hyp.hypothesis_key !== "unrelated_config_change" && matchesAny(txt, hyp.log_patterns || [])) {
          addSupport(l, "logs", `Log entry matches '${hyp.failure_mechanism}' indicators on ${l.service_name || "service"}.`);
          matchedLog = true;
        } else if (
          hyp.hypothesis_key === "connection_pool_exhaustion" &&
          matchesAny(txt, ["429", "local_rate_limit", "ejected"])
        ) {
          addContradict(l, "logs", `Log indicates rate-limiting/ejection rather than pool exhaustion.`);
          otherMechanismLog = true;
        }
      }
      matrixCells.logs = matchedLog ? "SUPPORTS" : otherMechanismLog ? "CONTRADICTS" : "NEUTRAL";
    }

    // C. Traces evaluation
    const usableTraces = (byCat.traces || []).filter(isUsable);
    if (usableTraces.length > 0) {
      let matchedTrace = false;
      let contradictedTrace = false;
      for (const t of usableTraces) {
        const txt = recordText(t);
        const status = String(t.normalized_data?.status_code || t.normalized_data?.raw?.status_code || "").toLowerCase();
        const isErrSpan = status === "error" || status === "deadline_exceeded" || txt.includes("503") || txt.includes("error");
        if (hyp.hypothesis_key === "unrelated_config_change") {
          if (t.service_name === incident.service_name && isErrSpan) {
            addContradict(t, "traces", `Error span occurred on '${incident.service_name}', not '${hyp.affected_component}'.`);
            contradictedTrace = true;
          }
        } else if (hyp.hypothesis_key === "upstream_dependency_failure") {
          if (t.service_name && t.service_name !== incident.service_name && isErrSpan) {
            addSupport(t, "traces", `Failed dependency span on '${t.service_name}' propagates error along call path.`);
            matchedTrace = true;
          } else if (t.service_name === incident.service_name && matchesAny(txt, ["pool", "connection_acquire"])) {
            addContradict(t, "traces", `Trace points to local connection-pool acquisition inside '${incident.service_name}'.`);
            contradictedTrace = true;
          }
        } else if (matchesAny(txt, hyp.trace_patterns || []) || (isErrSpan && t.service_name === incident.service_name)) {
          addSupport(t, "traces", `Trace span on '${t.service_name || "service"}' shows failure consistent with ${hyp.hypothesis_name}.`);
          matchedTrace = true;
        }
      }
      matrixCells.traces = contradictedTrace && !matchedTrace ? "CONTRADICTS" : matchedTrace ? "SUPPORTS" : "NEUTRAL";
    }

    // D. Configuration evaluation (checks target consistency + pre-incident timing!)
    const usableConfigs = (byCat.config || []).filter(isUsable);
    if (usableConfigs.length > 0) {
      let matchedConfig = false;
      let contradictedConfig = false;
      for (const c of usableConfigs) {
        const raw = c.normalized_data?.raw || c.normalized_data || {};
        const field = String(raw.field || "").toLowerCase();
        const cfgTs = c.timestamp ? new Date(c.timestamp).getTime() : null;
        const preIncident = cfgTs !== null && cfgTs <= detectedMs;
        const targetMatch = isTargetRelevantConfig(c, incident);

        if (hyp.hypothesis_key === "unrelated_config_change") {
          if (!targetMatch) {
            addContradict(
              c,
              "config",
              `Config revision '${raw.commit_sha || c.source_record_id}' targets '${raw.object_name || c.service_name}', which does not match '${incident.service_name}' (temporal proximity without target consistency).`
            );
            contradictedConfig = true;
          }
        } else if (targetMatch && preIncident) {
          if ((hyp.config_fields || []).length === 0 || matchesAny(field, hyp.config_fields || [])) {
            addSupport(
              c,
              "config",
              `Pre-incident config change '${raw.field || "setting"}' (${raw.previous_value} -> ${raw.current_value}) on '${raw.object_name || c.service_name}' precedes detection.`
            );
            matchedConfig = true;
          }
        } else if (!targetMatch) {
          neutral.push(makeEvidenceRef(c, "config", "NEUTRAL", `Config change on '${raw.object_name || c.service_name}' does not target '${incident.service_name}'.`));
        }
      }
      matrixCells.config = contradictedConfig && !matchedConfig ? "CONTRADICTS" : matchedConfig ? "SUPPORTS" : "NEUTRAL";
    }

    // E. Request & Service Health evaluation (logical user failures vs retries)
    const usableReqs = (byCat.requests || []).filter(isUsable);
    if (usableReqs.length > 0) {
      let matchedReq = false;
      if (hyp.hypothesis_key === "retry_amplification") {
        if (qualityReport.logical_request_summary?.retry_amplification_detected) {
          const sample = usableReqs.find((r) => String(r.request_id || "").includes("attempt")) || usableReqs[0];
          addSupport(
            sample,
            "requests",
            `Retry amplification detected: ${qualityReport.logical_request_summary.raw_failed_attempts} failed attempts across ${qualityReport.logical_request_summary.logical_failed_requests} logical requests.`
          );
          matchedReq = true;
        }
      } else if (hyp.hypothesis_key !== "unrelated_config_change") {
        const failedLogical = usableReqs.filter((r) => Number(r.normalized_data?.status_code ?? r.normalized_data?.raw?.status_code ?? 0) >= 500);
        if (failedLogical.length > 0) {
          addSupport(
            failedLogical[0],
            "requests",
            `${qualityReport.logical_request_summary?.logical_failed_requests || 1} logical failed user request(s) observed (retries deduplicated).`
          );
          matchedReq = true;
        }
      }
      matrixCells.requests = matchedReq ? "SUPPORTS" : "NEUTRAL";
    }

    const usableSvcObs = (byCat.service_health || []).filter(isUsable);
    for (const obs of usableSvcObs) {
      const status = String(obs.normalized_data?.status || obs.normalized_data?.raw?.status || "").toLowerCase();
      if (obs._effective_quality === "CONFLICTING" || status === "healthy") {
        if (hyp.hypothesis_key !== "unrelated_config_change") {
          addContradict(obs, "service_health", `Conflicting service observation on '${obs.service_name}' reports status='${status}' despite incident degradation.`);
        }
      } else if (status === "degraded" || status === "unhealthy") {
        addSupport(obs, "service_health", `Service observation confirms '${obs.service_name}' is '${status}'.`);
      }
    }

    // F. SLO evaluation (reuse R1/R8 outputs)
    const usableSlo = (byCat.slo || []).filter(isUsable);
    if (usableSlo.length > 0) {
      const slo = usableSlo[0];
      if (hyp.hypothesis_key !== "unrelated_config_change") {
        addSupport(slo, "slo", `R1/R8 SLO evaluation confirms reliability degradation (${slo.normalized_data?.summary || "SLO breach"}).`);
        matrixCells.slo = "SUPPORTS";
      } else {
        matrixCells.slo = "NEUTRAL";
      }
    }

    // G. Recovery validation
    const usableRecovery = (byCat.recovery || []).filter(isUsable);
    for (const rec of usableRecovery) {
      const txt = recordText(rec);
      if (txt.includes("rollback") && txt.includes("verified") && hyp.hypothesis_key === "configuration_regression") {
        addSupport(rec, "recovery", "Post-remediation verification/rollback aligns with configuration regression.");
      }
    }

    // Section 6 — Cross-Source Validation checks
    const hasLogToTraceLink = (relationships || []).some((e) => e.relationship_type === "LOG_TO_TRACE");
    const hasTraceHierarchy = (relationships || []).some((e) => e.relationship_type === "TRACE_HIERARCHY");
    const hasConfigToService = (relationships || []).some((e) => e.relationship_type === "CONFIG_TO_SERVICE");

    const crossSourceChecks = {
      temporal_consistency: supporting.some((s) => s.timestamp) && (usableConfigs.length === 0 || hyp.hypothesis_key !== "configuration_regression" || matrixCells.config === "SUPPORTS"),
      service_consistency: supporting.some((s) => s.service_name === incident.service_name),
      request_trace_consistency: hasLogToTraceLink || hasTraceHierarchy || (matrixCells.logs === "SUPPORTS" && matrixCells.traces === "SUPPORTS"),
      config_target_consistency: hyp.hypothesis_key === "unrelated_config_change" ? false : matrixCells.config === "SUPPORTS" ? true : null,
      has_config_to_service_link: hasConfigToService,
      contradictory_observations_present: contradicting.length > 0,
    };

    const independentCategoriesCount = supportingCategories.size;
    return {
      ...hyp,
      source_categories: [...supportingCategories],
      independent_source_count: independentCategoriesCount,
      supporting_evidence: supporting,
      contradicting_evidence: contradicting,
      neutral_evidence: neutral,
      missing_evidence: [...new Set(missing)],
      cross_source_checks: crossSourceChecks,
      matrix_cells: matrixCells,
      contradicting_categories: [...contradictingCategories],
    };
  });
}
