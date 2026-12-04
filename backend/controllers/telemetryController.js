import {
  getOperationalOverview,
  getTelemetryServicesSummary,
  getTelemetryStatus,
  ingestLogs,
  ingestMetrics,
  ingestTraces,
  queryLogs,
  queryMetrics,
  queryTraces,
} from "../services/telemetryService.js";

function parsePagination(query) {
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { limit, offset };
}

export async function getStatus(req, res) {
  try {
    const scenarioId = req.query.scenarioId || "LIVE";
    const data = await getTelemetryStatus(scenarioId);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getMetrics(req, res) {
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryMetrics({
      serviceId: req.params.serviceId || req.query.serviceId,
      scenarioId: req.query.scenarioId || "LIVE",
      limit,
      offset,
    });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getLogs(req, res) {
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryLogs({
      serviceId: req.params.serviceId || req.query.serviceId,
      scenarioId: req.query.scenarioId || "LIVE",
      level: req.query.level,
      limit,
      offset,
    });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getTraces(req, res) {
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryTraces({
      serviceId: req.query.serviceId,
      traceId: req.params.traceId || req.query.traceId,
      scenarioId: req.query.scenarioId || "LIVE",
      limit,
      offset,
    });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getServices(req, res) {
  try {
    const scenarioId = req.query.scenarioId || "LIVE";
    const data = await getTelemetryServicesSummary(scenarioId);
    if (req.params.serviceId) {
      const match = data.find((s) => s.id === req.params.serviceId);
      if (!match) return res.status(404).json({ success: false, message: "Service not found" });
      return res.json({ success: true, data: match });
    }
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getOperations(req, res) {
  try {
    const { limit } = parsePagination(req.query);
    const data = await getOperationalOverview({
      serviceId: req.query.serviceId || null,
      limit,
    });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function postIngestMetrics(req, res) {
  try {
    const result = await ingestMetrics(req.body);
    if (result.error) return res.status(result.status).json({ success: false, message: result.error });
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function postIngestLogs(req, res) {
  try {
    const result = await ingestLogs(req.body);
    if (result.error) return res.status(result.status).json({ success: false, message: result.error });
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function postIngestTraces(req, res) {
  try {
    const result = await ingestTraces(req.body);
    if (result.error) return res.status(result.status).json({ success: false, message: result.error });
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
}
