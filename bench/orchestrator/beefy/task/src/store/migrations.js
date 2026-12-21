export const CURRENT_VERSION = 1;

export function migrate(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid store file");
  }
  if (!Array.isArray(raw.issues)) throw new Error("Invalid store file");
  return {
    version: CURRENT_VERSION,
    issues: raw.issues,
    comments: Array.isArray(raw.comments) ? raw.comments : [],
  };
}
