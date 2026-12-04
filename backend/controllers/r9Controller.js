import { discoverIncidentEvidenceSources } from "../services/r9EvidenceDiscoveryService.js";
import {
  buildAndPersistEvidenceContext,
  collectAndIndexIncidentEvidence,
  correlateAndPersistEvidence,
  getIncidentRelationships,
  getIncidentTimeline,
  getIndexedEvidenceById,
  getStoredEvidenceContext,
  searchIndexedEvidence,
} from "../services/r9EvidenceContextService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

function ok(res, data, scenario = "LIVE", extraMeta = {}, statusCode = 200) {
  return res.status(statusCode).json({
    success: true,
    data,
    meta: {
      timestamp: new Date().toISOString(),
      scenario,
      ...extraMeta,
    },
  });
}

function fail(res, status, code, message) {
  return res.status(status).json({
    success: false,
    message,
    error: { code, message, stage: "R9_EVIDENCE" },
  });
}

function parseScenario(req) {
  return req.query?.scenarioId || req.body?.scenarioId || null;
}

export async function postDiscoverEvidence(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await discoverIncidentEvidenceSources(id, {
      scenarioId: parseScenario(req),
      windowBeforeMinutes: Number(req.body?.windowBeforeMinutes || req.query?.windowBeforeMinutes) || 180,
      windowAfterMinutes: Number(req.body?.windowAfterMinutes || req.query?.windowAfterMinutes) || 180,
    });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id);
  } catch (err) {
    return fail(res, 500, "R9_DISCOVERY_ERROR", err.message);
  }
}

export async function getEvidenceSources(req, res) {
  return postDiscoverEvidence(req, res);
}

export async function postCollectEvidence(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await collectAndIndexIncidentEvidence(id, {
      scenarioId: parseScenario(req),
      staleThresholdHours: Number(req.body?.staleThresholdHours || req.query?.staleThresholdHours) || 24,
    });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id, { count: data.evidence_count });
  } catch (err) {
    return fail(res, 500, "R9_COLLECTION_ERROR", err.message);
  }
}

export async function getIncidentEvidenceRecords(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  const scenarioId = req.query.scenarioId || "LIVE";
  try {
    const data = await searchIndexedEvidence({
      incidentId: id,
      scenarioId,
      evidenceType: req.query.evidenceType,
      serviceId: req.query.serviceId,
      traceId: req.query.traceId,
      requestId: req.query.requestId,
      relevanceLevel: req.query.relevanceLevel,
      validationStatus: req.query.validationStatus,
      timelinePhase: req.query.phase,
      from: req.query.from,
      to: req.query.to,
      search: req.query.search,
      sort: req.query.sort || "timestamp_desc",
      limit: req.query.limit || 50,
      offset: req.query.offset || 0,
    });
    return ok(res, data, scenarioId, { pagination: data.pagination });
  } catch (err) {
    return fail(res, 500, "R9_RECORDS_QUERY_ERROR", err.message);
  }
}

export async function postCorrelateEvidence(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await correlateAndPersistEvidence(id, {
      scenarioId: parseScenario(req),
      recollect: Boolean(req.body?.recollect),
    });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id, { correlation_count: data.correlation_count });
  } catch (err) {
    return fail(res, 500, "R9_CORRELATION_ERROR", err.message);
  }
}

export async function getEvidenceRelationships(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await getIncidentRelationships(id, { scenarioId: parseScenario(req) });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id);
  } catch (err) {
    return fail(res, 500, "R9_RELATIONSHIPS_ERROR", err.message);
  }
}

export async function postBuildEvidenceContext(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const useGemini = req.body?.useGemini !== false && req.query?.useGemini !== "false";
    const data = await buildAndPersistEvidenceContext(id, {
      scenarioId: parseScenario(req),
      useGemini,
    });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id);
  } catch (err) {
    return fail(res, 500, "R9_CONTEXT_BUILD_ERROR", err.message);
  }
}

export async function getEvidenceContext(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await getStoredEvidenceContext(id, { scenarioId: parseScenario(req) });
    return ok(res, data, data?.scenario_id || parseScenario(req) || "LIVE");
  } catch (err) {
    return fail(res, 500, "R9_CONTEXT_FETCH_ERROR", err.message);
  }
}

export async function getEvidenceTimeline(req, res) {
  const { id } = req.params;
  if (!isValidUuid(id)) return fail(res, 400, "INVALID_INCIDENT_ID", "Invalid incident UUID");
  try {
    const data = await getIncidentTimeline(id, {
      scenarioId: parseScenario(req),
      phase: req.query.phase,
      evidenceType: req.query.evidenceType,
      serviceName: req.query.serviceName,
      from: req.query.from,
      to: req.query.to,
    });
    if (!data) return fail(res, 404, "INCIDENT_NOT_FOUND", "Incident not found");
    return ok(res, data, data.scenario_id);
  } catch (err) {
    return fail(res, 500, "R9_TIMELINE_ERROR", err.message);
  }
}

export async function searchEvidence(req, res) {
  const scenarioId = req.query.scenarioId || "LIVE";
  const incidentId = req.query.incidentId || null;
  if (incidentId && !isValidUuid(incidentId)) {
    return fail(res, 400, "INVALID_INCIDENT_ID", "incidentId must be a valid UUID");
  }
  const serviceId = req.query.serviceId || null;
  if (serviceId && !isValidUuid(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const data = await searchIndexedEvidence({
      incidentId,
      scenarioId,
      serviceId,
      serviceName: req.query.serviceName,
      evidenceType: req.query.evidenceType,
      traceId: req.query.traceId,
      requestId: req.query.requestId,
      relevanceLevel: req.query.relevanceLevel,
      validationStatus: req.query.validationStatus,
      timelinePhase: req.query.phase,
      from: req.query.from,
      to: req.query.to,
      search: req.query.search,
      sort: req.query.sort || "timestamp_desc",
      limit: req.query.limit || 50,
      offset: req.query.offset || 0,
    });
    return ok(res, data, scenarioId, { pagination: data.pagination });
  } catch (err) {
    return fail(res, 500, "R9_SEARCH_ERROR", err.message);
  }
}

export async function getEvidenceDetail(req, res) {
  const { evidenceId } = req.params;
  if (!isValidUuid(evidenceId)) {
    return fail(res, 400, "INVALID_EVIDENCE_ID", "evidenceId must be a valid UUID");
  }
  const scenarioId = req.query.scenarioId || null;
  try {
    const data = await getIndexedEvidenceById(evidenceId, { scenarioId });
    if (!data) return fail(res, 404, "EVIDENCE_NOT_FOUND", "Evidence record not found");
    return ok(res, data, data.scenario_id);
  } catch (err) {
    return fail(res, 500, "R9_EVIDENCE_DETAIL_ERROR", err.message);
  }
}
