import { getSimulatedClusterState } from "../adapters/simulatedClusterAdapter.js";
import { executeApprovedAction, listIncidentActions } from "../services/r5Service.js";

export async function postIncidentAction(req, res) {
  try {
    const result = await executeApprovedAction(req.params.id, req.body);
    res.status(result.httpStatus).json(result.body);
  } catch (error) {
    console.error("Error executing action:", error.message);
    res.status(500).json({ error: "EXECUTION_ERROR", message: "Failed to execute action" });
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
