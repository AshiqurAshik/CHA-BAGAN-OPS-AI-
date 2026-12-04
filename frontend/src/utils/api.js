const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000/api";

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
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const json = await res.json().catch(() => ({}));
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
}
