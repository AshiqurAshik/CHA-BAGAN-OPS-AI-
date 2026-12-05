import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";
import { ensureR10Schema } from "./r10Schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/r11_git_saga_schema.sql");

let ensurePromise = null;

export async function ensureR11Schema() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await ensureR10Schema();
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
