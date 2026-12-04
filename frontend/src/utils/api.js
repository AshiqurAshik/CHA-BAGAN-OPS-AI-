const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000/api";

export async function apiRequest(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const msg =
      (typeof json.error === "object" ? json.error?.message : json.error) ||
      json.message ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return json.data;
}
