import { sql } from "../config/neon.js";
import { getSimulatedClusterState } from "../adapters/simulatedClusterAdapter.js";
import { executeApprovedAction, listIncidentActions } from "../services/r5Service.js";

export async function postIncidentAction(req, res) {
  const incidentId = req.params.id;
  const actionId = req.body?.action_id || null;
  try {
    const result = await executeApprovedAction(incidentId, req.body);
    if (result.httpStatus >= 400 && result.body?.error) {
      return res.status(result.httpStatus).json({
        success: false,
        error: {
          code: result.body.error,
          message: result.body.message,
          stage: "R5_EXECUTION",
          incident_id: incidentId,
          detail: result.body.detail || null,
        },
      });
    }
    res.status(result.httpStatus).json(result.body);
  } catch (error) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        incident_id: incidentId,
        action_id: actionId,
        stage: "R5_EXECUTION",
        code: error.code || "EXECUTION_ERROR",
        message: error.message,
        stack: error.stack,
      })
    );
    res.status(500).json({
      success: false,
      error: {
        code: error.code || "EXECUTION_ERROR",
        message: error.message || "Failed to execute action",
        stage: "R5_EXECUTION",
        incident_id: incidentId,
      },
    });
  }
}

export async function getIncidentActions(req, res) {
  try {
    const rows = await listIncidentActions(req.params.id);
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error("Error listing actions:", error.message);
    res.status(500).json({ success: false, message: "Failed to list actions" });
  }
}

export function getClusterState(_req, res) {
  res.json({ success: true, data: getSimulatedClusterState() });
}

export async function getPlatformStatus(_req, res) {
  try {
    await sql.query("SELECT 1");
    res.json({ success: true, data: { platform: "operational", database: "connected", timestamp: new Date().toISOString() } });
  } catch (error) {
    res.status(503).json({ success: false, message: error.message });
  }
}

export async function getPlatformHistory(_req, res) {
  try {
    const rows = await sql.query(
      `SELECT id, incident_id, service_id, event_type, actor, summary, created_at
       FROM history_events
       ORDER BY created_at DESC
       LIMIT 100`
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch platform history" });
  }
}
