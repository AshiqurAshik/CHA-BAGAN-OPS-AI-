import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/monitoring_r13_schema.sql");

let ensurePromise = null;

export async function ensureMonitoringSchema() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      const raw = await fs.readFile(SCHEMA_PATH, "utf8");
      const cleaned = raw.replace(/^\s*--.*$/gm, "");
      const statements = cleaned
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await sql.query(stmt);
      }
      // Seed default monitoring SLO config if none exists
      await sql.query(
        `INSERT INTO monitoring_slo_configs
         (service_name, availability_target, latency_target_ms, latency_compliance_pct, success_rate_target, evaluation_window_days, warning_threshold_pct, critical_threshold_pct)
         VALUES ('cha-bagan-backend', 99.900, 500, 95.000, 99.000, 30, 50.00, 0.00)
         ON CONFLICT (service_name) DO NOTHING`
      );
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}
