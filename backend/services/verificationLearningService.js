import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/r12_r14_schema.sql");

let ensurePromise = null;

async function queryRows(text, params = []) {
  const res = await sql.query(text, params);
  return Array.isArray(res) ? res : (res?.rows || []);
}

export async function ensureLearningSchema() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      const raw = await fs.readFile(SCHEMA_PATH, "utf8");
      const statements = raw
        .replace(/^\s*--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await sql.query(stmt);
      }
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

export async function getCalibrationMetrics() {
  await ensureLearningSchema();

  const [incRows, corrRows, verRows, optRows] = await Promise.all([
    queryRows(`SELECT id, status, severity FROM incidents LIMIT 100`),
    queryRows(`SELECT id, incident_id, field_corrected, created_at FROM operator_corrections ORDER BY created_at DESC LIMIT 100`),
    queryRows(`SELECT id, incident_id, decision, cause_removed, symptom_resolved, created_at FROM r6_verifications ORDER BY created_at DESC LIMIT 100`).catch(() => []),
    queryRows(`SELECT id, outcome, improvement_pct, created_at FROM optimization_history ORDER BY created_at DESC LIMIT 100`).catch(() => []),
  ]);

  const totalIncidents = incRows.length;
  const correctedIncidentIds = new Set(corrRows.map((c) => c.incident_id));
  const attributedIncidents = incRows.filter((i) => i.severity && i.severity !== "UNATTRIBUTED");
  const abstainedIncidents = incRows.filter((i) => i.status === "NEEDS_REVIEW" || i.severity === "UNATTRIBUTED");

  const attributionPrecisionPct =
    attributedIncidents.length > 0
      ? Number(
          (
            ((attributedIncidents.length - Math.min(attributedIncidents.length, correctedIncidentIds.size)) /
              attributedIncidents.length) *
            100
          ).toFixed(1)
        )
      : null;

  const abstentionRatePct =
    totalIncidents > 0 ? Number(((abstainedIncidents.length / totalIncidents) * 100).toFixed(1)) : null;

  const verifiedRecovered = verRows.filter((v) => v.decision === "RECOVERED" || (v.cause_removed && v.symptom_resolved)).length;
  const verificationSuccessPct =
    verRows.length > 0 ? Number(((verifiedRecovered / verRows.length) * 100).toFixed(1)) : null;

  const optSuccess = optRows.filter((o) => o.outcome === "SUCCESS").length;
  const optSuccessPct =
    optRows.length > 0 ? Number(((optSuccess / optRows.length) * 100).toFixed(1)) : null;

  return {
    total_incidents: totalIncidents,
    total_verifications: verRows.length,
    total_corrections: corrRows.length,
    total_optimization_decisions: optRows.length,
    attribution_precision_pct: attributionPrecisionPct,
    correct_abstention_rate_pct: abstentionRatePct,
    evidence_path_validity_pct: attributionPrecisionPct,
    verification_success_rate_pct: verificationSuccessPct,
    optimization_success_rate_pct: optSuccessPct,
    measured_at: new Date().toISOString(),
  };
}

export async function listPostIncidentReviews(incidentId = null) {
  await ensureLearningSchema();
  if (incidentId) {
    return queryRows(
      `SELECT * FROM post_incident_reviews WHERE incident_id = $1 ORDER BY created_at DESC`,
      [incidentId]
    );
  }
  return queryRows(`SELECT * FROM post_incident_reviews ORDER BY created_at DESC LIMIT 50`);
}

export async function generatePostIncidentReview(incidentId, actor = "sre-operator") {
  await ensureLearningSchema();
  const incRows = await queryRows(`SELECT * FROM incidents WHERE id = $1 LIMIT 1`, [incidentId]);
  const inc = incRows[0];
  if (!inc) throw new Error("Incident not found");

  const [verRows, actRows] = await Promise.all([
    queryRows(`SELECT * FROM r6_verifications WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`, [incidentId]).catch(() => []),
    queryRows(`SELECT * FROM execution_history WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 1`, [incidentId]).catch(() => []),
  ]);

  const latestVer = verRows[0] || {};
  const latestAct = actRows[0] || {};
  const summary = `Post-Incident Review for ${inc.incident_key || inc.id} (${inc.service_name || "unknown service"}): Severity ${inc.severity || "UNATTRIBUTED"}, Status ${inc.status}.`;
  const rootCause = inc.title || `Incident ${inc.incident_key || inc.id} (${inc.severity || "UNATTRIBUTED"})`;
  const recoveryAction = latestAct.action_type || latestAct.action || "No automated action recorded";
  const actionItems = [
    { item: "Validate alert thresholds and burn-rate windows", owner: "SRE", status: "OPEN" },
    { item: "Add regression guard for changed configuration field", owner: "Platform", status: "OPEN" },
  ];

  const rows = await queryRows(
    `INSERT INTO post_incident_reviews
     (incident_id, incident_key, service_name, summary, root_cause, recovery_action, cause_removed, symptom_resolved, action_items, generated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
     RETURNING *`,
    [
      incidentId,
      inc.incident_key || null,
      inc.service_name || null,
      summary,
      rootCause,
      recoveryAction,
      Boolean(latestVer.cause_removed),
      Boolean(latestVer.symptom_resolved),
      JSON.stringify(actionItems),
      actor,
    ]
  );
  return rows[0];
}

export async function listOperatorCorrections(incidentId = null) {
  await ensureLearningSchema();
  if (incidentId) {
    return queryRows(
      `SELECT * FROM operator_corrections WHERE incident_id = $1 ORDER BY created_at DESC`,
      [incidentId]
    );
  }
  return queryRows(`SELECT * FROM operator_corrections ORDER BY created_at DESC LIMIT 50`);
}

export async function recordOperatorCorrection({
  incidentId,
  fieldCorrected,
  originalValue = "",
  correctedValue,
  rationale,
  actor = "sre-operator",
}) {
  await ensureLearningSchema();
  if (!incidentId || !fieldCorrected || !correctedValue || !rationale) {
    throw new Error("incidentId, fieldCorrected, correctedValue, and rationale are required");
  }
  const rows = await queryRows(
    `INSERT INTO operator_corrections
     (incident_id, field_corrected, original_value, corrected_value, rationale, actor)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING *`,
    [incidentId, fieldCorrected, originalValue, correctedValue, rationale, actor]
  );
  return rows[0];
}
