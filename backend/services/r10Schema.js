import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";
import { ensureR9Schema } from "./r9Schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/r10_attribution_schema.sql");

let ensurePromise = null;

export async function ensureR10Schema() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await ensureR9Schema();
      const raw = await fs.readFile(SCHEMA_PATH, "utf8");
      const cleaned = raw.replace(/^\s*--.*$/gm, "");
      const statements = cleaned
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
