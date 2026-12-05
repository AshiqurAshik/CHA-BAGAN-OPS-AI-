import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "../config/neon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "../config/optimization_schema.sql");

let ensurePromise = null;

const DEFAULT_SERVICES = [
  { name: "cha-bagan-backend", replicas: 2, worker_concurrency: 4, cpu_limit_millicores: 1000, memory_limit_mb: 512, cache_enabled: false, db_pool_size: 10 },
  { name: "gateway-edge", replicas: 2, worker_concurrency: 8, cpu_limit_millicores: 1000, memory_limit_mb: 512, cache_enabled: true, db_pool_size: 8 },
  { name: "payment-processor", replicas: 2, worker_concurrency: 6, cpu_limit_millicores: 1500, memory_limit_mb: 768, cache_enabled: false, db_pool_size: 12 },
  { name: "checkout-api", replicas: 3, worker_concurrency: 6, cpu_limit_millicores: 1000, memory_limit_mb: 512, cache_enabled: false, db_pool_size: 10 },
];

export async function ensureOptimizationSchema() {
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

      await sql.query(
        `INSERT INTO optimization_policies (id)
         VALUES ('default')
         ON CONFLICT (id) DO NOTHING`
      );

      for (const svc of DEFAULT_SERVICES) {
        await sql.query(
          `INSERT INTO optimization_runtime_state
           (service_name, replicas, worker_concurrency, cpu_limit_millicores, memory_limit_mb, cache_enabled, db_pool_size)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (service_name) DO NOTHING`,
          [
            svc.name,
            svc.replicas,
            svc.worker_concurrency,
            svc.cpu_limit_millicores,
            svc.memory_limit_mb,
            svc.cache_enabled,
            svc.db_pool_size,
          ]
        );
      }
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

export async function queryRows(text, params = []) {
  const res = await sql.query(text, params);
  return Array.isArray(res) ? res : (res?.rows || []);
}
