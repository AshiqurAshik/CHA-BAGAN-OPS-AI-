import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";

let schemaEnsuredPromise = null;

/**
 * Idempotently ensure R9 evidence_records, evidence_relationships, and evidence_contexts tables exist.
 * Preserves all existing tables and data cleanly.
 */
export async function ensureR9Schema() {
  if (!schemaEnsuredPromise) {
    schemaEnsuredPromise = (async () => {
      const dir = path.dirname(fileURLToPath(import.meta.url));
      const sqlPath = path.resolve(dir, "../config/r9_evidence_schema.sql");
      const rawSql = fs
        .readFileSync(sqlPath, "utf8")
        .replace(/^\s*--.*$/gm, "");
      const statements = rawSql
        .split(/;\s*(?:\r?\n|$)/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const stmt of statements) {
        await sql.query(stmt);
      }
      return true;
    })().catch((err) => {
      schemaEnsuredPromise = null;
      throw err;
    });
  }
  return schemaEnsuredPromise;
}
