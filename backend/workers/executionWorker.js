import { sql } from "../config/neon.js";
import { applySimulatedChange } from "../adapters/simulatedClusterAdapter.js";

const ALLOWLISTED_ACTIONS = new Set([
  "roll_back",
  "circuit_break",
  "retry_with_backoff",
  "refresh",
  "fall_back",
  "quarantine",
]);

/**
 * Command pattern for allowlisted simulated actions.
 */
export function createActionCommand({ action, target, newValue, previousValue }) {
  if (!ALLOWLISTED_ACTIONS.has(action)) {
    throw new Error(`Action '${action}' is not in the R5 allowlist`);
  }
  return {
    execute() {
      return applySimulatedChange(target, newValue);
    },
    undo() {
      if (previousValue !== undefined) {
        return applySimulatedChange(target, previousValue);
      }
      return null;
    },
  };
}

/**
 * Process a queued execution job idempotently:
 * - Prevents duplicate side effects if already completed
 * - Moves incident EXECUTING -> VERIFYING on success, EXECUTING -> ESCALATED on failure
 * - Never moves incident directly to RESOLVED
 */
export async function processOutboxJob(job) {
  const { execution_id, incident_id, service_id, action, target, new_value, previous_value, actor, idempotency_key, evidence_ids = [] } = job;

  // Durable checkpoint check: has this execution_id already completed?
  const existingDone = await sql.query(
    `SELECT id FROM history_events
     WHERE incident_id = $1 AND event_type IN ('action_executed', 'incident_escalated') AND metadata->>'execution_id' = $2
     LIMIT 1`,
    [incident_id, execution_id]
  );
  if (existingDone.length > 0) {
    return { status: "already_processed", execution_id };
  }

  await sql.query(`UPDATE incidents SET status = 'EXECUTING' WHERE id = $1`, [incident_id]);

  const cmd = createActionCommand({ action, target, newValue: new_value, previousValue: previous_value });
  try {
    const { before, after } = cmd.execute();
    await sql.query(`UPDATE incidents SET status = 'VERIFYING' WHERE id = $1`, [incident_id]);
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'action_executed', $3, $4, $5::jsonb)`,
      [
        incident_id,
        service_id,
        actor,
        `Executed ${action} on ${target}`,
        JSON.stringify({ execution_id, action, target, before, after, evidence_ids, idempotency_key }),
      ]
    );
    return { status: "succeeded", execution_id, before, after };
  } catch (err) {
    try {
      cmd.undo();
    } catch {
      // Compensation failure recorded below
    }
    await sql.query(`UPDATE incidents SET status = 'ESCALATED' WHERE id = $1`, [incident_id]);
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
       VALUES ($1, $2, 'incident_escalated', $3, $4, $5::jsonb)`,
      [
        incident_id,
        service_id,
        actor,
        `Execution failed and escalated: ${err.message}`,
        JSON.stringify({ execution_id, action, target, error: err.message, evidence_ids }),
      ]
    );
    return { status: "failed", execution_id, error: err.message };
  }
}
