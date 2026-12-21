export const PRIORITIES = ["low", "medium", "high"];

export function normalizePriority(value) {
  if (value === undefined || value === null || value === "") return "medium";
  if (typeof value !== "string") throw new TypeError("priority must be a string");
  const normalized = value.trim().toLowerCase();
  if (!PRIORITIES.includes(normalized)) {
    throw new Error(`priority must be one of: ${PRIORITIES.join(", ")}`);
  }
  return normalized;
}
