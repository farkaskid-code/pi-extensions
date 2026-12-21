export const STATUSES = ["open", "closed"];

export function normalizeStatus(value) {
  if (value === undefined || value === null || value === "") return "open";
  if (typeof value !== "string") throw new TypeError("status must be a string");
  const normalized = value.trim().toLowerCase();
  if (!STATUSES.includes(normalized)) {
    throw new Error(`status must be one of: ${STATUSES.join(", ")}`);
  }
  return normalized;
}
