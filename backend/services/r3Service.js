import { sql } from "../config/neon.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { evaluateServiceSlo } from "./sloService.js";

/**
 * Compute retry amplification metrics from internal attempt counters.
 * Returns insufficient_data if total_attempts <= 0.
 */
export function computeRetryAmplification({
  total_attempts = 0,
  failed_attempts = 0,
  retry_attempts = 0,
  failed_logical_requests = 0,
}) {
  if (!total_attempts || total_attempts <= 0) {
    return {
      status: "insufficient_data",
      total_internal_attempts: null,
      failed_internal_attempts: null,
      internal_error_rate: null,
      retry_attempts: null,
      original_logical_requests: null,
      attempts_per_failed_request: null,
      load_amplification_factor: null,
    };
  }

  const originalLogical = Math.max(0, total_attempts - retry_attempts);
  const internalErrorRate = Number(((failed_attempts / total_attempts) * 100).toFixed(2));
  const attemptsPerFailed =
    failed_logical_requests > 0
      ? Number((failed_attempts / failed_logical_requests).toFixed(2))
      : 0;
  const loadAmp =
    originalLogical > 0
      ? Number((total_attempts / originalLogical).toFixed(2))
      : null;

  return {
    status: "ok",
    total_internal_attempts: total_attempts,
    failed_internal_attempts: failed_attempts,
    internal_error_rate: internalErrorRate,
    retry_attempts,
    original_logical_requests: originalLogical,
    attempts_per_failed_request: attemptsPerFailed,
    load_amplification_factor: loadAmp,
  };
}

/**
 * Deterministic severity classification based on R1 burn-rate, user-visible impact,
 * replica/route/canary confinement, and internal-only anomalies.
 */
export function classifySeverity({
  sliResult,
  burnRateResult,
  affectedRoutes = [],
  replicaImpact = null,
  canaryOnly = false,
  internalOnlyAnomaly = false,
}) {
  const hasUserFailures = (sliResult?.error_budget?.consumed_failures || 0) > 0;
  const triggeredTier = burnRateResult?.triggered_tier;

  if (triggeredTier && hasUserFailures && triggeredTier.tier === 1) {
    return {
      severity: "SEV-1",
      severity_reason: `User-visible failures (${sliResult.error_rate_percentage}%) burning error budget at ${triggeredTier.short_burn_rate}x (>= ${triggeredTier.threshold}x page threshold).`,
    };
  }

  if (replicaImpact?.status === "ok" && replicaImpact.failed_replicas === 1 && replicaImpact.total_replicas > 1) {
    return {
      severity: "SEV-2",
      severity_reason: `Impact confined to 1 of ${replicaImpact.total_replicas} replicas (${replicaImpact.failed_pods.join(", ")}).`,
    };
  }

  if (canaryOnly || affectedRoutes.length === 1 || (hasUserFailures && !triggeredTier)) {
    return {
      severity: "SEV-2",
      severity_reason: canaryOnly
        ? "Impact confined to canary subset."
        : affectedRoutes.length === 1
        ? `Impact confined to single route (${affectedRoutes[0].route}).`
        : "Localized user-visible impact below page burn-rate threshold.",
    };
  }

  if (internalOnlyAnomaly && !hasUserFailures) {
    return {
      severity: "SEV-3",
      severity_reason: "Confirmed internal/configuration anomaly without measured user-visible impact.",
    };
  }

  return {
    severity: "SEV-3",
    severity_reason: "No user-visible SLO breach detected.",
  };
}

export async function runBlastRadiusAssessment(incidentId, { persist = true } = {}) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const scenarioId = inferScenarioFromIncident(incident);
  const serviceId = incident.service_id;

  const sloEval = await evaluateServiceSlo({ serviceId, scenarioId, persist: false });
  if (!sloEval) {
    return {
      incident_id: incidentId,
      scenario_id: scenarioId || "LIVE",
      assessment_status: "insufficient_data",
      reason: "Active SLO configuration not found for service",
    };
  }

  const cls = sloEval.classification;
  const obsRows = scenarioId
    ? await sql.query(
        `SELECT id, route, outcome, attempt_number, is_canary, mesh_rejected
         FROM request_observations
         WHERE service_id = $1 AND scenario_id = $2`,
        [serviceId, scenarioId]
      )
    : await sql.query(
        `SELECT id, route, outcome, attempt_number, is_canary, mesh_rejected
         FROM request_observations
         WHERE service_id = $1 AND scenario_id = 'LIVE'`,
        [serviceId]
      );

  // Route-level breakdown
  const routeMap = new Map();
  let retryAttempts = 0;
  let failedAttempts = 0;

  for (const row of obsRows) {
    const r = row.route || "/unknown";
    if (!routeMap.has(r)) routeMap.set(r, { route: r, total: 0, failed: 0 });
    const entry = routeMap.get(r);
    entry.total += 1;
    if (Number(row.attempt_number) > 1) retryAttempts += 1;
    if (String(row.outcome).toLowerCase() !== "success") {
      entry.failed += 1;
      failedAttempts += 1;
    }
  }

  const affectedRoutes = [...routeMap.values()].filter((r) => r.failed > 0);
  const retryAmp = computeRetryAmplification({
    total_attempts: obsRows.length,
    failed_attempts: failedAttempts,
    retry_attempts: retryAttempts,
    failed_logical_requests: cls.failed_requests,
  });

  const replicaImpact = {
    status: "insufficient_data",
    total_replicas: null,
    healthy_replicas: null,
    failed_replicas: null,
    failed_pods: [],
  };

  const severityResult = classifySeverity({
    sliResult: sloEval.sli,
    burnRateResult: sloEval.burn_rate,
    affectedRoutes,
    replicaImpact,
    canaryOnly: cls.excluded_canary > 0 && cls.failed_requests === 0,
    internalOnlyAnomaly: cls.failed_requests === 0 && failedAttempts > 0,
  });

  const assessment = {
    incident_id: incidentId,
    scenario_id: scenarioId || "LIVE",
    affected_services: cls.failed_requests > 0 || failedAttempts > 0
      ? [{
          service_id: serviceId,
          service_name: incident.service_name,
          impact_type: "direct",
          total_logical_requests: cls.eligible_requests,
          failed_logical_requests: cls.failed_requests,
          user_visible_error_rate: sloEval.sli.error_rate_percentage,
        }]
      : [],
    affected_routes: affectedRoutes,
    total_user_visible_requests: cls.eligible_requests,
    successful_user_visible_requests: cls.successful_requests,
    failed_user_visible_requests: cls.failed_requests,
    user_visible_error_rate: sloEval.sli.error_rate_percentage,
    ...retryAmp,
    replica_impact: replicaImpact,
    burn_rate: sloEval.burn_rate.triggered_tier,
    page_threshold: sloEval.config.ladder?.[0]?.factor ?? null,
    severity: severityResult.severity,
    severity_reason: severityResult.severity_reason,
    attribution_status: incident.attributed_cause?.investigation_status || "UNATTRIBUTED",
    assessment_status: cls.eligible_requests > 0 ? "completed" : "insufficient_data",
  };

  if (persist) {
    await sql.query(
      `UPDATE incidents SET blast_radius = $1::jsonb, severity = $2, severity_reason = $3 WHERE id = $4`,
      [JSON.stringify(assessment), severityResult.severity, severityResult.severity_reason, incidentId]
    );
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'r3_blast_radius_assessed', 'r3-blast-radius-engine', $3, $4::jsonb)`,
      [incidentId, serviceId, severityResult.severity_reason, JSON.stringify({ severity: severityResult.severity })]
    );
  }

  return assessment;
}

export async function getBlastRadius(incidentId) {
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;
  return {
    incident,
    blast_radius: incident.blast_radius || null,
  };
}
