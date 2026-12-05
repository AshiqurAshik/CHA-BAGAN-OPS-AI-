import { EventEmitter } from "node:events";
import winston from "winston";

export const logEventBus = new EventEmitter();
logEventBus.setMaxListeners(50);

const REDACT_PATTERN = /(password|passwd|secret|token|jwt|api[_-]?key|authorization|bearer|postgres(?:ql)?:\/\/[^\s"']+)/gi;

export function redactSensitiveText(input) {
  if (input === null || input === undefined) return input;
  return String(input).replace(REDACT_PATTERN, "[REDACTED]");
}

const recentLogs = [];

const winstonLogger = winston.createLogger({
  level: process.env.LOG_LEVEL || "debug",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [new winston.transports.Console({ silent: process.env.NODE_ENV === "test" })],
});

async function pushToLoki(entry) {
  const lokiUrl = process.env.LOKI_URL || "http://localhost:3100";
  try {
    const nsTimestamp = `${BigInt(new Date(entry.timestamp).getTime()) * 1000000n}`;
    await fetch(`${lokiUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(800),
      body: JSON.stringify({
        streams: [
          {
            stream: {
              service_name: entry.service,
              level: entry.level.toUpperCase(),
            },
            values: [[nsTimestamp, JSON.stringify(entry)]],
          },
        ],
      }),
    });
  } catch {
    // Non-fatal when Loki container is not running
  }
}

export function emitStructuredLog({
  level = "info",
  service = "cha-bagan-backend",
  message = "",
  request_id = null,
  trace_id = null,
  error = null,
} = {}) {
  const normLevel = String(level || "info").toUpperCase();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    level: ["INFO", "WARN", "ERROR", "DEBUG"].includes(normLevel) ? normLevel : "INFO",
    service: String(service || "cha-bagan-backend"),
    message: redactSensitiveText(message),
    request_id: request_id || null,
    trace_id: trace_id || null,
    error: error ? redactSensitiveText(typeof error === "string" ? error : error.message) : null,
  };

  winstonLogger.log(entry.level.toLowerCase(), entry.message, entry);
  recentLogs.unshift(entry);
  if (recentLogs.length > 500) recentLogs.length = 500;

  logEventBus.emit("log", entry);
  pushToLoki(entry);
  return entry;
}

export async function queryStructuredLogs({
  level = null,
  service = null,
  search = null,
  traceId = null,
  from = null,
  to = null,
  limit = 100,
} = {}) {
  const lokiUrl = process.env.LOKI_URL || "http://localhost:3100";
  let source = "winston_buffer";
  let items = [...recentLogs];

  // Try Loki query_range first if reachable
  try {
    const endNs = BigInt(to ? new Date(to).getTime() : Date.now()) * 1000000n;
    const startNs = BigInt(from ? new Date(from).getTime() : Date.now() - 3600000) * 1000000n;
    const selector = service ? `{service_name="${service}"}` : `{service_name=~".+"}`;
    const res = await fetch(
      `${lokiUrl}/loki/api/v1/query_range?query=${encodeURIComponent(selector)}&start=${startNs}&end=${endNs}&limit=${limit}`,
      { signal: AbortSignal.timeout(1000) }
    );
    if (res.ok) {
      const json = await res.json();
      const lokiEntries = [];
      for (const stream of json?.data?.result || []) {
        for (const [tsNs, line] of stream.values || []) {
          try {
            const parsed = JSON.parse(line);
            lokiEntries.push(parsed);
          } catch {
            lokiEntries.push({
              id: tsNs,
              timestamp: new Date(Number(BigInt(tsNs) / 1000000n)).toISOString(),
              level: stream.stream?.level || "INFO",
              service: stream.stream?.service_name || "unknown",
              message: redactSensitiveText(line),
            });
          }
        }
      }
      if (lokiEntries.length > 0) {
        items = lokiEntries.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        source = "loki";
      }
    }
  } catch {
    // Fallback to live Winston buffer
  }

  if (level && level !== "ALL") {
    items = items.filter((l) => l.level === String(level).toUpperCase());
  }
  if (service && service !== "ALL") {
    items = items.filter((l) => l.service === service);
  }
  if (traceId) {
    items = items.filter((l) => l.trace_id === traceId);
  }
  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    items = items.filter(
      (l) =>
        String(l.message || "").toLowerCase().includes(q) ||
        String(l.trace_id || "").toLowerCase().includes(q) ||
        String(l.service || "").toLowerCase().includes(q)
    );
  }
  if (from) {
    const fMs = new Date(from).getTime();
    items = items.filter((l) => new Date(l.timestamp).getTime() >= fMs);
  }
  if (to) {
    const tMs = new Date(to).getTime();
    items = items.filter((l) => new Date(l.timestamp).getTime() <= tMs);
  }

  return {
    source,
    total: items.length,
    logs: items.slice(0, Math.min(200, Math.max(1, Number(limit) || 100))),
  };
}
