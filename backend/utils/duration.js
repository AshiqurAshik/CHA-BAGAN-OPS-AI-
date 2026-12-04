const UNIT_MS = {
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Parse a compact duration string (e.g. "5m", "30m", "1h", "2h", "6h", "1d", "3d") into milliseconds.
 */
export function parseDurationMs(value) {
  if (typeof value !== "string") {
    throw new Error(`Invalid duration: ${value}`);
  }
  const match = value.trim().match(/^(\d+)([mhd])$/i);
  if (!match) {
    throw new Error(`Unsupported duration format: ${value}`);
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  return amount * UNIT_MS[unit];
}
