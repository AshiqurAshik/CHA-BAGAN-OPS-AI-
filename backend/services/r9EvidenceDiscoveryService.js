import { sql } from "../config/neon.js";
import { resolveTargetForService } from "../adapters/simulatedClusterAdapter.js";
import { getIncidentById, inferScenarioFromIncident } from "./r2EvidenceService.js";
import { ensureR9Schema } from "./r9Schema.js";

/**
 * Resolve bounded investigation window and scenario for a given incident.
 * Strictly isolates scenarios: never mixes LIVE and DEMO telemetry.
 */
export async function selectIncidentForEvidence(
  incidentId,
  { scenarioId = null, windowBeforeMinutes = 180, windowAfterMinutes = 180 } = {}
) {
  await ensureR9Schema();
  const incident = await getIncidentById(incidentId);
  if (!incident) return null;

  const resolvedScenario = String(scenarioId || inferScenarioFromIncident(incident) || "LIVE");
  const detectedMs = incident.detected_at ? new Date(incident.detected_at).getTime() : Date.now();
  const resolvedMs = incident.resolved_at ? new Date(incident.resolved_at).getTime() : Date.now();
  const baseStartMs = detectedMs - Number(windowBeforeMinutes) * 60000;
  const baseEndMs = Math.max(detectedMs, resolvedMs) + Number(windowAfterMinutes) * 60000;

  const targetRes = resolveTargetForService(incident.service_name);
  const candidateTargets = [
    ...new Set(
      [
        incident.service_name,
        targetRes?.target,
        incident.attributed_cause?.validated_attribution?.candidate_change?.object_name,
      ].filter(Boolean)
    ),
  ];

  return {
    incident,
    scenario_id: resolvedScenario,
    candidate_targets: candidateTargets,
    window: {
      start_utc: new Date(baseStartMs).toISOString(),
      end_utc: new Date(baseEndMs).toISOString(),
      incident_detected_utc: incident.detected_at ? new Date(incident.detected_at).toISOString() : null,
      window_before_minutes: Number(windowBeforeMinutes),
      window_after_minutes: Number(windowAfterMinutes),
    },
  };
}

/**
 * R9 Stage 2 — Evidence Discovery
 * Probes existing telemetry, config, SLO, remediation, and history sources for an incident.
 * Gracefully degrades if an individual source is unavailable or empty.
 */
export async function discoverIncidentEvidenceSources(incidentId, options = {}) {
  const ctx = await selectIncidentForEvidence(incidentId, options);
  if (!ctx) return null;

  const { incident, scenario_id: scenarioId, candidate_targets: targets, window } = ctx;
  const serviceId = incident.service_id;
  const serviceName = incident.service_name;

  const probe = async (name, sourceTable, moduleName, queryFn) => {
    try {
      const res = await queryFn();
      const count = Number(res?.count || 0);
      return {
        source_key: name,
        source_table: sourceTable,
        module: moduleName,
        available: true,
        status: count > 0 ? "AVAILABLE" : "NO_DATA",
        record_count: count,
        last_observed_at: res?.latest || null,
        error: null,
      };
    } catch (err) {
      return {
        source_key: name,
        source_table: sourceTable,
        module: moduleName,
        available: false,
        status: "UNAVAILABLE",
        record_count: 0,
        last_observed_at: null,
        error: err.message,
      };
    }
  };

  const sources = await Promise.all([
    probe("metrics", "metric_series", "R7/R8 Metrics", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(window_end) AS latest
         FROM metric_series
         WHERE labels->>'scenario_id' = $1
           AND (labels->>'service_id' = $2 OR labels->>'service_name' = $3 OR (labels->>'service_id') IS NULL)`,
        [scenarioId, serviceId, serviceName]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("logs", "log_lines", "R7 Logs", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(logged_at) AS latest
         FROM log_lines
         WHERE scenario_id = $1
           AND (service_id = $2 OR service_name = $3 OR (service_id IS NULL AND logged_at BETWEEN $4 AND $5))`,
        [scenarioId, serviceId, serviceName, window.start_utc, window.end_utc]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("traces", "trace_spans", "R7 Distributed Traces", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt
         FROM trace_spans
         WHERE scenario_id = $1
           AND (service_id = $2 OR service_name = $3)`,
        [scenarioId, serviceId, serviceName]
      );
      return { count: rows[0]?.cnt || 0, latest: null };
    }),
    probe("requests", "request_observations", "R1/R3 Request Observations", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(observed_at) AS latest
         FROM request_observations
         WHERE scenario_id = $1 AND service_id = $2`,
        [scenarioId, serviceId]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("service_observations", "service_observations", "Service Health Snapshots", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(observed_at) AS latest
         FROM service_observations
         WHERE service_id = $1`,
        [serviceId]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("config_revisions", "config_revisions", "Configuration History", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(committed_at) AS latest
         FROM config_revisions
         WHERE scenario_id = $1 AND (object_name = ANY($2::text[]) OR path ILIKE $3)`,
        [scenarioId, targets, `%${serviceName}%`]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("slo_evaluations", "slo_configs", "R1/R8 SLO Engine", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS latest
         FROM slo_configs
         WHERE service_id = $1 AND is_active = TRUE`,
        [serviceId]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("remediation", "remediation_plans", "R4/R5 Remediation", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS latest
         FROM remediation_plans
         WHERE incident_id = $1`,
        [incidentId]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
    probe("history_events", "history_events", "R5/R6 Audit & Verification", async () => {
      const rows = await sql.query(
        `SELECT COUNT(*)::int AS cnt, MAX(created_at) AS latest
         FROM history_events
         WHERE incident_id = $1 AND event_type NOT LIKE 'r9_%'`,
        [incidentId]
      );
      return { count: rows[0]?.cnt || 0, latest: rows[0]?.latest || null };
    }),
  ]);

  return {
    incident: {
      id: incident.id,
      incident_code: incident.incident_code,
      service_id: incident.service_id,
      service_name: incident.service_name,
      title: incident.title,
      severity: incident.severity,
      status: incident.status,
      detected_at: incident.detected_at,
      resolved_at: incident.resolved_at,
    },
    scenario_id: scenarioId,
    window,
    sources,
    summary: {
      available_sources: sources.filter((s) => s.status === "AVAILABLE").map((s) => s.source_key),
      no_data_sources: sources.filter((s) => s.status === "NO_DATA").map((s) => s.source_key),
      unavailable_sources: sources.filter((s) => !s.available).map((s) => s.source_key),
      total_discovered_records: sources.reduce((s, x) => s + (x.record_count || 0), 0),
    },
  };
}
