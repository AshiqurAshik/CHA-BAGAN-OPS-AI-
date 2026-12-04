import { sql } from "../config/neon.js";
import { getSimulatedClusterState, resetSimulatedCluster } from "../adapters/simulatedClusterAdapter.js";
import { generateRecoveryPlan } from "../services/r4Service.js";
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
  const incidentId = req.params.id;
  try {
    const rows = await listIncidentActions(incidentId);
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error("Error listing actions:", error.message);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to list actions",
      error: {
        code: error.code || "ACTIONS_FETCH_FAILED",
        message: error.message || "Failed to list actions",
        stage: "R5_ACTIONS",
        incident_id: incidentId,
      },
    });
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

/**
 * DEMO ONLY: Reset simulated cluster defaults, move ESCALATED / stuck demo incidents
 * back to PLANNING, and create fresh PENDING recovery plans without deleting history_events.
 */
export async function postDemoReset(_req, res) {
  try {
    const clusterState = resetSimulatedCluster();

    const stuckIncidents = await sql.query(
      `SELECT i.id, i.incident_code, i.status, i.service_id
       FROM incidents i
       WHERE i.status IN ('ESCALATED', 'EXECUTING', 'AWAITING_APPROVAL', 'VERIFYING', 'PLANNING')
       ORDER BY i.incident_code ASC`
    );

    const resetCodes = [];
    for (const inc of stuckIncidents) {
      await sql.query(`UPDATE incidents SET status = 'PLANNING' WHERE id = $1`, [inc.id]);
      await generateRecoveryPlan(inc.id, { force: true, preserveStatus: "PLANNING" });
      await sql.query(
        `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
         VALUES ($1, $2, 'demo_reset', 'demo-reset-controller', $3, $4::jsonb)`,
        [
          inc.id,
          inc.service_id,
          `[DEMO ONLY] Reset ${inc.incident_code} from ${inc.status} to PLANNING with fresh PENDING plan (history preserved).`,
          JSON.stringify({ demo_only: true, previous_status: inc.status, new_status: "PLANNING" }),
        ]
      );
      resetCodes.push(inc.incident_code);
    }

    res.json({
      success: true,
      data: {
        demo_only: true,
        reset_count: resetCodes.length,
        incident_codes: resetCodes,
        history_preserved: true,
        cluster_state: clusterState,
      },
    });
  } catch (error) {
    console.error("Error running demo reset:", error.message);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to reset demo state",
      error: {
        code: error.code || "DEMO_RESET_FAILED",
        message: error.message || "Failed to reset demo state",
        stage: "DEMO_RESET",
      },
    });
  }
}
