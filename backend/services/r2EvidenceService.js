import { sql } from "../config/neon.js";

export function inferScenarioFromIncident(incident) {
  if (incident?.attributed_cause?.scenario_id) {
    return incident.attributed_cause.scenario_id;
  }
  const match = String(incident?.title || "").match(/\(([^)]+)\)/);
  if (match && match[1]) {
    return match[1].trim();
  }
  return null;
}

export async function getIncidentById(incidentId) {
  const rows = await sql.query(
    `SELECT i.*, s.service_name, s.service_type
     FROM incidents i
     LEFT JOIN services s ON s.id = i.service_id
     WHERE i.id = $1
     LIMIT 1`,
    [incidentId]
  );
  return rows[0] || null;
}

export async function listIncidents() {
  return sql.query(
    `SELECT i.id, i.incident_code, i.service_id, s.service_name, i.title, i.severity, i.status, i.detected_at, i.attributed_cause
     FROM incidents i
     LEFT JOIN services s ON s.id = i.service_id
     ORDER BY i.detected_at DESC
     LIMIT 50`
  );
}

/**
 * Collect metrics, logs, traces, and config revisions for an incident without mixing scenarios.
 */
export async function collectIncidentEvidence(incident) {
  const scenarioId = inferScenarioFromIncident(incident);
  const serviceId = incident.service_id;

  const metrics = scenarioId
    ? await sql.query(
        `SELECT id, metric_name, value, labels, window_start, window_end, created_at
         FROM metric_series
         WHERE labels->>'service_id' = $1 AND labels->>'scenario_id' = $2
         ORDER BY created_at DESC
         LIMIT 50`,
        [serviceId, scenarioId]
      )
    : await sql.query(
        `SELECT id, metric_name, value, labels, window_start, window_end, created_at
         FROM metric_series
         WHERE labels->>'service_id' = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [serviceId]
      );

  const logs = scenarioId
    ? await sql.query(
        `SELECT id, scenario_id, logged_at, service_name, service_id, level, message, trace_id
         FROM log_lines
         WHERE service_id = $1 AND scenario_id = $2
         ORDER BY logged_at DESC
         LIMIT 100`,
        [serviceId, scenarioId]
      )
    : await sql.query(
        `SELECT id, scenario_id, logged_at, service_name, service_id, level, message, trace_id
         FROM log_lines
         WHERE service_id = $1
         ORDER BY logged_at DESC
         LIMIT 100`,
        [serviceId]
      );

  const traces = scenarioId
    ? await sql.query(
        `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
         FROM trace_spans
         WHERE service_id = $1 AND scenario_id = $2
         LIMIT 100`,
        [serviceId, scenarioId]
      )
    : await sql.query(
        `SELECT id, scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes
         FROM trace_spans
         WHERE service_id = $1
         LIMIT 100`,
        [serviceId]
      );

  const configRevisions = scenarioId
    ? await sql.query(
        `SELECT id, scenario_id, repository, path, object_kind, object_name, field, previous_value, current_value, commit_sha, author, committed_at, message, is_emergency
         FROM config_revisions
         WHERE scenario_id = $1
         ORDER BY committed_at DESC
         LIMIT 50`,
        [scenarioId]
      )
    : await sql.query(
        `SELECT id, scenario_id, repository, path, object_kind, object_name, field, previous_value, current_value, commit_sha, author, committed_at, message, is_emergency
         FROM config_revisions
         ORDER BY committed_at DESC
         LIMIT 50`
      );

  const missingEvidence = [];
  if (metrics.length === 0) missingEvidence.push("metric_series");
  if (logs.length === 0) missingEvidence.push("log_lines");
  if (traces.length === 0) missingEvidence.push("trace_spans");
  if (configRevisions.length === 0) missingEvidence.push("config_revisions");

  return {
    scenario_id: scenarioId,
    metrics,
    logs,
    traces,
    config_revisions: configRevisions,
    missing_evidence: missingEvidence,
  };
}
