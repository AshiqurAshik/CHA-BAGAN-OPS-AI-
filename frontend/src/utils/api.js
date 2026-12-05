const RAW_API_BASE = (import.meta.env.VITE_API_URL || "https://cha-bagan-backend.vercel.app/api").replace(/\/+$/, "");
export const API_BASE = RAW_API_BASE.endsWith("/api") ? RAW_API_BASE : `${RAW_API_BASE}/api`;
export const API_ORIGIN = API_BASE.replace(/\/api$/, "");
const DEFAULT_TIMEOUT_MS = 15000;

export function normalizeApiError(err, fallbackStage = null) {
  if (!err) return null;
  if (typeof err === "string") {
    return { code: "REQUEST_FAILED", message: err, stage: fallbackStage, detail: null };
  }
  return {
    code: err.code || (err.status ? `HTTP_${err.status}` : "REQUEST_FAILED"),
    message: err.message || "Unexpected request error",
    stage: err.stage || fallbackStage,
    detail: err.detail || null,
  };
}

export async function apiRequest(path, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, headers: customHeaders, ...fetchOptions } = options;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: { "Content-Type": "application/json", ...(customHeaders || {}) },
      signal: controller.signal,
      ...fetchOptions,
    });

    const rawText = await res.text();
    let json = {};
    if (rawText) {
      try {
        json = JSON.parse(rawText);
      } catch {
        const parseErr = new Error(`Invalid JSON response from server (HTTP ${res.status})`);
        parseErr.code = "INVALID_JSON_RESPONSE";
        parseErr.status = res.status;
        throw parseErr;
      }
    }

    if (!res.ok || json.success === false) {
      const errObj = typeof json.error === "object" && json.error !== null ? json.error : {};
      const msg =
        errObj.message ||
        (typeof json.error === "string" ? json.error : null) ||
        json.message ||
        `Request failed (${res.status})`;
      const error = new Error(msg);
      error.code = errObj.code || (typeof json.error === "string" ? json.error : null) || `HTTP_${res.status}`;
      error.stage = errObj.stage || null;
      error.status = res.status;
      error.detail = errObj.detail || null;
      throw error;
    }

    return json.data;
  } catch (err) {
    if (err.name === "AbortError") {
      if (timedOut) {
        const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms (${path})`);
        timeoutErr.code = "REQUEST_TIMEOUT";
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw err;
    }
    if (!err.status && (err instanceof TypeError || /fetch|network/i.test(err.message))) {
      const connErr = new Error(`Backend unavailable at ${API_BASE} (${err.message})`);
      connErr.code = "BACKEND_UNAVAILABLE";
      connErr.status = 503;
      throw connErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}
