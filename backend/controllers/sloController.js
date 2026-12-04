import {
  evaluateServiceSlo,
  getActiveSloConfig,
  getAvailableScenarios,
  getMonitoredServices,
  updateSloConfig,
} from "../services/sloService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id) {
  return typeof id === "string" && UUID_REGEX.test(id);
}

export async function listServices(_req, res) {
  try {
    const services = await getMonitoredServices();
    res.json({ success: true, data: services });
  } catch (error) {
    console.error("Error listing monitored services:", error.message);
    res.status(500).json({ success: false, message: "Failed to load services" });
  }
}

export async function listScenarios(_req, res) {
  try {
    const scenarios = await getAvailableScenarios();
    res.json({ success: true, data: scenarios });
  } catch (error) {
    console.error("Error listing scenarios:", error.message);
    res.status(500).json({ success: false, message: "Failed to load scenarios" });
  }
}

export async function getConfig(req, res) {
  const { serviceId } = req.params;
  if (!isValidUuid(serviceId)) {
    return res.status(400).json({ success: false, message: "Invalid serviceId" });
  }

  try {
    const config = await getActiveSloConfig(serviceId);
    if (!config) {
      return res.status(404).json({ success: false, message: "Active SLO config not found" });
    }
    res.json({ success: true, data: config });
  } catch (error) {
    console.error("Error fetching SLO config:", error.message);
    res.status(500).json({ success: false, message: "Failed to load SLO config" });
  }
}

export async function putConfig(req, res) {
  const { serviceId } = req.params;
  if (!isValidUuid(serviceId)) {
    return res.status(400).json({ success: false, message: "Invalid serviceId" });
  }

  const { objective, window_days, exclusions, ladder } = req.body || {};
  if (objective !== undefined && (Number.isNaN(Number(objective)) || Number(objective) <= 0 || Number(objective) > 100)) {
    return res.status(400).json({ success: false, message: "objective must be between 0 and 100" });
  }
  if (window_days !== undefined && (!Number.isInteger(Number(window_days)) || Number(window_days) < 1)) {
    return res.status(400).json({ success: false, message: "window_days must be a positive integer" });
  }

  try {
    const updated = await updateSloConfig(serviceId, { objective, window_days, exclusions, ladder });
    if (!updated) {
      return res.status(404).json({ success: false, message: "Active SLO config not found" });
    }
    res.json({ success: true, data: updated });
  } catch (error) {
    console.error("Error updating SLO config:", error.message);
    res.status(500).json({ success: false, message: "Failed to update SLO config" });
  }
}

export async function evaluateSlo(req, res) {
  const { serviceId } = req.params;
  if (!isValidUuid(serviceId)) {
    return res.status(400).json({ success: false, message: "Invalid serviceId" });
  }

  const rawScenario = req.query.scenarioId || req.body?.scenarioId || "LIVE";
  const scenarioId = rawScenario === "LIVE" ? null : String(rawScenario);
  const persist = req.method === "POST" || req.query.persist === "true";
  const rawLatObj = req.query.latencyObjectiveMs || req.body?.latencyObjectiveMs;
  const latencyObjectiveMs =
    rawLatObj !== undefined && rawLatObj !== "" && !Number.isNaN(Number(rawLatObj))
      ? Math.max(1, Number(rawLatObj))
      : null;

  try {
    const result = await evaluateServiceSlo({ serviceId, scenarioId, persist, latencyObjectiveMs });
    if (!result) {
      return res.status(404).json({ success: false, message: "Active SLO config not found for service" });
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Error evaluating SLO:", error.message);
    res.status(500).json({ success: false, message: "Failed to evaluate SLO" });
  }
}
