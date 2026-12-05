/**
 * Official R10 Section 5 Engines:
 * A. Response classification (response_flags x reporter)
 * B. Four-source change ingestion (git, gitops, k8s_audit, feature_flags)
 * E. Actor attribution (author, merger, bot, service_account)
 * F. Emergency change linkage & authorship ambiguity handling
 */

const FLAG_MECHANISM_MAP = {
  UO: { mechanism: "connection_pool_overflow", label: "Upstream Overflow / Pool Saturation" },
  URX: { mechanism: "retry_amplification", label: "Upstream Retry Limit Exceeded" },
  UF: { mechanism: "upstream_connection_failure", label: "Upstream Connection Failure" },
  UT: { mechanism: "deadline_exceeded", label: "Upstream Request Timeout / Deadline" },
  UH: { mechanism: "host_ejection", label: "No Healthy Upstream (Host Ejection)" },
  RL: { mechanism: "mesh_rate_limit_shedding", label: "Rate Limited (Local / Mesh)" },
  DC: { mechanism: "downstream_termination", label: "Downstream Connection Termination" },
};

function parseFlagsAndReporter(rec) {
  const raw = rec.normalized_data?.raw || rec.normalized_data || {};
  const attrs = raw.attributes || rec.normalized_data?.attributes || {};
  const msg = String(raw.message || rec.normalized_data?.summary || "").toUpperCase();

  const statusCode = Number(raw.status_code ?? attrs["http.status_code"] ?? attrs.status_code ?? (rec.normalized_data?.outcome === "failure" ? 503 : 0));
  let responseFlags = raw.response_flags || attrs.response_flags || attrs["envoy.response_flags"] || null;
  if (!responseFlags) {
    const flagMatch = msg.match(/\b(UO|URX|UF|UT|UH|RL|DC)\b/);
    if (flagMatch) responseFlags = flagMatch[1];
  }

  let reporter = raw.reporter || attrs.reporter || attrs["mesh.reporter"] || null;
  if (!reporter) {
    if (attrs.ambient_waypoint || String(attrs.component || "").toLowerCase().includes("waypoint") || msg.includes("WAYPOINT")) {
      reporter = "waypoint";
    } else if (String(rec.service_name || "").includes("gateway")) {
      reporter = "gateway";
    }
  }

  const protocol = String(raw.protocol || attrs["network.protocol.name"] || attrs.protocol || "").toLowerCase();
  const isHttp2 = protocol.includes("h2") || protocol.includes("http/2") || protocol.includes("grpc") || msg.includes("RST_STREAM");
  const isWaypoint = String(reporter || "").toLowerCase() === "waypoint" || Boolean(attrs.ambient_waypoint);

  const healthyRatio = attrs.healthy_endpoints_ratio ?? raw.healthy_endpoints_ratio ?? null;
  const ejectionScope =
    responseFlags === "UH"
      ? healthyRatio !== null && Number(healthyRatio) > 0
        ? "PARTIAL_EJECTION"
        : healthyRatio === 0
        ? "FULL_EJECTION"
        : "UNSPECIFIED_EJECTION"
      : null;

  return {
    statusCode,
    responseFlags: responseFlags ? String(responseFlags).toUpperCase() : null,
    reporter: reporter ? String(reporter).toLowerCase() : null,
    isHttp2,
    isWaypoint,
    ejectionScope,
  };
}

/**
 * A. Response Classification: classifies every HTTP 5xx and 429 using response_flags x reporter.
 * Never classifies from HTTP status alone when statistics (flags/reporter) are missing.
 */
export function classifyHttpResponses(records = []) {
  const classified = [];
  const matrixCounts = {};
  let missingStatsCount = 0;
  let http2Count = 0;
  let waypointCount = 0;
  let partialEjectionCount = 0;
  let fullEjectionCount = 0;

  for (const rec of records) {
    if (!["request", "trace", "log"].includes(rec.evidence_type)) continue;
    const parsed = parseFlagsAndReporter(rec);
    const is5xxOr429 = (parsed.statusCode >= 500 && parsed.statusCode < 600) || parsed.statusCode === 429;
    const hasMeshFlags = Boolean(parsed.responseFlags);
    if (!is5xxOr429 && !hasMeshFlags) continue;

    const statsMissing = !parsed.responseFlags || !parsed.reporter;
    if (statsMissing) missingStatsCount += 1;
    if (parsed.isHttp2) http2Count += 1;
    if (parsed.isWaypoint) waypointCount += 1;
    if (parsed.ejectionScope === "PARTIAL_EJECTION") partialEjectionCount += 1;
    if (parsed.ejectionScope === "FULL_EJECTION") fullEjectionCount += 1;

    const flagInfo = parsed.responseFlags ? FLAG_MECHANISM_MAP[parsed.responseFlags] : null;
    const classification = statsMissing
      ? "UNCLASSIFIABLE_MISSING_STATS"
      : flagInfo
      ? `${flagInfo.mechanism}`
      : `flag_${parsed.responseFlags}_by_${parsed.reporter}`;

    const matrixKey = `${parsed.responseFlags || "MISSING_FLAG"} × ${parsed.reporter || "MISSING_REPORTER"}`;
    matrixCounts[matrixKey] = (matrixCounts[matrixKey] || 0) + 1;

    classified.push({
      evidence_id: rec.id,
      source_record_id: rec.source_record_id,
      evidence_type: rec.evidence_type,
      service_name: rec.service_name || null,
      timestamp: rec.timestamp || null,
      status_code: parsed.statusCode || null,
      response_flags: parsed.responseFlags || "MISSING",
      reporter: parsed.reporter || "MISSING",
      matrix_key: matrixKey,
      classification,
      classification_label: statsMissing
        ? "Missing response_flags or reporter statistics (not classified from HTTP status alone)"
        : flagInfo?.label || classification,
      statistics_missing: statsMissing,
      protocol_variant: parsed.isHttp2 ? "HTTP/2" : "HTTP/1.1",
      ambient_waypoint: parsed.isWaypoint,
      ejection_scope: parsed.ejectionScope,
    });
  }

  return {
    total_5xx_429_analyzed: classified.length,
    missing_statistics_count: missingStatsCount,
    http2_variations_count: http2Count,
    ambient_waypoint_count: waypointCount,
    partial_ejection_count: partialEjectionCount,
    full_ejection_count: fullEjectionCount,
    matrix_summary: Object.entries(matrixCounts).map(([key, count]) => ({ matrix_key: key, count })),
    items: classified.slice(0, 50),
  };
}

function classifyChangeSource(rec) {
  const raw = rec.normalized_data?.raw || rec.normalized_data || {};
  const meta = raw.metadata || {};
  const explicitSource = String(raw.change_source || meta.change_source || "").toLowerCase();
  if (["git", "gitops", "k8s_audit", "feature_flag", "feature_flags"].includes(explicitSource)) {
    return explicitSource === "feature_flags" ? "feature_flag" : explicitSource;
  }
  const objKind = String(raw.object_kind || "").toLowerCase();
  const repo = String(raw.repository || "").toLowerCase();
  const pathStr = String(raw.path || "").toLowerCase();
  if (objKind.includes("featureflag") || pathStr.includes("feature-flag") || pathStr.includes("flags")) {
    return "feature_flag";
  }
  if (repo.includes("argocd") || repo.includes("flux") || objKind.includes("gitops") || pathStr.includes("gitops")) {
    return "gitops";
  }
  if (
    ["deployment", "destinationrule", "envoyfilter", "virtualservice", "configmap", "hpa", "k8s"].some((k) =>
      objKind.includes(k)
    )
  ) {
    return "k8s_audit";
  }
  return "git";
}

/**
 * B, E, F. Four-Source Change Ingestion + Separated Actor Attribution + Emergency Change Handling.
 */
export function ingestFourSourceChangesAndActors(evidenceBundle, incident) {
  const { by_category: byCat } = evidenceBundle;
  const rawChanges = [
    ...(byCat.config || []),
    ...(byCat.recovery || []).filter((r) => {
      const et = String(r.normalized_data?.raw?.event_type || "").toLowerCase();
      return et.includes("config") || et.includes("gitops") || et.includes("k8s") || et.includes("feature_flag") || et.includes("deploy");
    }),
  ];

  const changes = [];
  const sourceCounts = { git: 0, gitops: 0, k8s_audit: 0, feature_flag: 0 };
  const emergencyChanges = [];
  const actorRecords = [];

  for (const rec of rawChanges) {
    const raw = rec.normalized_data?.raw || rec.normalized_data || {};
    const meta = raw.metadata || {};
    const sourceType = classifyChangeSource(rec);
    sourceCounts[sourceType] = (sourceCounts[sourceType] || 0) + 1;

    const author = raw.author || meta.author || null;
    const merger = raw.merger || meta.merger || null;
    const bot = raw.bot || meta.bot || (String(author || "").includes("[bot]") ? author : null);
    const serviceAccount = raw.service_account || meta.service_account || null;

    const missingAuthorship = !author && !merger && !bot && !serviceAccount;
    const splitResponsibility = Boolean(author && merger && author !== merger);
    const emergency = Boolean(raw.is_emergency || meta.is_emergency);
    const authorshipStatus = missingAuthorship
      ? "MISSING"
      : splitResponsibility || (emergency && !merger)
      ? "AMBIGUOUS"
      : "VERIFIED";

    const changeRecordId = rec.source_record_id || rec.id;
    const entry = {
      evidence_id: rec.id,
      change_record_id: changeRecordId,
      source_type: sourceType,
      timestamp: rec.timestamp || raw.committed_at || null,
      target_service: rec.service_name || raw.object_name || null,
      object_kind: raw.object_kind || null,
      object_name: raw.object_name || null,
      field: raw.field || null,
      previous_value: raw.previous_value ?? null,
      current_value: raw.current_value ?? null,
      commit_sha: raw.commit_sha || null,
      is_emergency: emergency,
      summary: raw.message || rec.normalized_data?.summary || `${sourceType} change`,
      actors: {
        author: author || "UNKNOWN",
        merger: merger || "UNKNOWN",
        bot: bot || "NONE",
        service_account: serviceAccount || "UNKNOWN",
      },
      authorship_status: authorshipStatus,
      matches_incident_service:
        (rec.service_id && incident.service_id && rec.service_id === incident.service_id) ||
        String(rec.service_name || "").toLowerCase() === String(incident.service_name || "").toLowerCase() ||
        String(raw.object_name || "").toLowerCase().includes(String(incident.service_name || "").split("-")[0].toLowerCase()),
    };

    changes.push(entry);
    actorRecords.push({
      change_record_id: changeRecordId,
      source_type: sourceType,
      is_emergency: emergency,
      authorship_status: authorshipStatus,
      ...entry.actors,
    });
    if (emergency) {
      emergencyChanges.push({
        change_record_id: changeRecordId,
        source_type: sourceType,
        timestamp: entry.timestamp,
        target: entry.object_name || entry.target_service,
        authorship_status: authorshipStatus,
      });
    }
  }

  changes.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

  return {
    total_changes: changes.length,
    source_counts: sourceCounts,
    emergency_changes: emergencyChanges,
    has_ambiguous_authorship: actorRecords.some((a) => a.authorship_status !== "VERIFIED"),
    changes,
    actors: actorRecords,
  };
}
