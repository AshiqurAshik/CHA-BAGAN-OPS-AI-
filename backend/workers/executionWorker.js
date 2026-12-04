import { sql } from "../config/neon.js";
import { applySimulatedChange, resolveExactTarget } from "../adapters/simulatedClusterAdapter.js";
import { withOtelSpan } from "../config/otel.js";
import { captureTelemetrySnapshot } from "../services/sharedTelemetryService.js";

export const ALLOWLISTED_ACTIONS = new Set([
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
  const {
    execution_id,
    incident_id,
    service_id,
    service_name = null,
    scenario_id = "LIVE",
    action,
    target,
    new_value,
    previous_value,
    actor,
    idempotency_key,
    evidence_ids = [],
    telemetry_before = null,
    trace_id = null,
  } = job;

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

  // Validate action and exact simulated cluster target before moving incident to EXECUTING
  if (!ALLOWLISTED_ACTIONS.has(action)) {
    return {
      status: "failed",
      execution_id,
      error: "UNSUPPORTED_ACTION",
      message: `Action '${action}' is not in the R5 allowlist.`,
    };
  }
  if (!resolveExactTarget(target)) {
    return {
      status: "failed",
      execution_id,
      error: "UNKNOWN_TARGET",
      message: `Target '${target}' does not exist in simulated cluster; execution aborted before state transition.`,
    };
  }

  const prevRows = await sql.query(`SELECT status FROM incidents WHERE id = $1 LIMIT 1`, [incident_id]);
  const previousStatus = prevRows[0]?.status || "AWAITING_APPROVAL";

  return withOtelSpan(
    "r5.processOutboxJob",
    { "incident.id": incident_id, "service.id": service_id, "remediation.action": action, "remediation.target": target },
    async (otelCtx) => {
      const effectiveTraceId = otelCtx?.traceId || trace_id || null;
      await sql.query(`UPDATE incidents SET status = 'EXECUTING' WHERE id = $1`, [incident_id]);

      let cmd;
      try {
        cmd = createActionCommand({ action, target, newValue: new_value, previousValue: previous_value });
        const { before, after } = cmd.execute();
        const telemetryAfter = await captureTelemetrySnapshot({
          serviceId: service_id,
          serviceName: service_name,
          scenarioId: scenario_id,
        }).catch(() => null);

        await sql.query(`UPDATE incidents SET status = 'VERIFYING' WHERE id = $1`, [incident_id]);
        await sql.query(
          `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
           VALUES ($1, $2, 'action_executed', $3, $4, $5::jsonb)`,
          [
            incident_id,
            service_id,
            actor,
            `Executed ${action} on ${target}`,
            JSON.stringify({
              execution_id,
              action,
              target,
              before,
              after,
              telemetry_before,
              telemetry_after: telemetryAfter,
              trace_id: effectiveTraceId,
              evidence_ids,
              idempotency_key,
            }),
          ]
        );
        return {
          status: "succeeded",
          execution_id,
          before,
          after,
          telemetry_before,
          telemetry_after: telemetryAfter,
          trace_id: effectiveTraceId,
        };
      } catch (err) {
        try {
          cmd?.undo();
        } catch {
          // Compensation failure recorded below
        }
        try {
          await sql.query(`UPDATE incidents SET status = 'ESCALATED' WHERE id = $1`, [incident_id]);
        } catch {
          await sql.query(`UPDATE incidents SET status = $1 WHERE id = $2`, [previousStatus, incident_id]).catch(() => {});
        }
        await sql.query(
          `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
           VALUES ($1, $2, 'incident_escalated', $3, $4, $5::jsonb)`,
          [
            incident_id,
            service_id,
            actor,
            `Execution failed and escalated: ${err.message}`,
            JSON.stringify({ execution_id, action, target, error: err.message, previous_status: previousStatus, trace_id: effectiveTraceId, evidence_ids }),
          ]
        ).catch(() => {});
        return { status: "failed", execution_id, error: "EXECUTION_FAILED", message: err.message };
      }
    }
  );
}
