import crypto from "node:crypto";
import { sql } from "../config/neon.js";

export function hashRequestBody(body) {
  const normalized = JSON.stringify({
    plan_id: body.plan_id,
    action_id: body.action_id,
    action: body.action,
    target: body.target,
    actor: body.actor,
  });
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

export async function findIdempotencyRecord(idempotencyKey) {
  const rows = await sql.query(
    `SELECT id, incident_id, metadata, created_at
     FROM history_events
     WHERE event_type = 'r5_idempotency' AND metadata->>'idempotency_key' = $1
     ORDER BY created_at ASC
     LIMIT 1`,
    [idempotencyKey]
  );
  return rows[0] || null;
}

export async function saveIdempotencyRecord({ incidentId, serviceId, idempotencyKey, actionId, requestHash, executionRecord }) {
  await sql.query(
    `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata)
     VALUES ($1, $2, 'r5_idempotency', $3, $4, $5::jsonb)`,
    [
      incidentId,
      serviceId,
      executionRecord.actor,
      `Idempotency record for key ${idempotencyKey}`,
      JSON.stringify({
        idempotency_key: idempotencyKey,
        action_id: actionId,
        request_hash: requestHash,
        original_outcome: executionRecord,
      }),
    ]
  );
}
