import { DEFAULT_ACTOR } from "./config.js";

export function createAuditLog() {
  const entries = [];
  return {
    record({ bookmarkId, action, actor, details }) {
      const entry = {
        id: `audit_${entries.length + 1}`,
        bookmarkId,
        action,
        // BUG: actor defaults to undefined instead of DEFAULT_ACTOR.
        actor: actor ?? undefined,
        at: new Date().toISOString(),
        details: details ?? {},
      };
      entries.push(entry);
      return entry;
    },
    list(bookmarkId) {
      return entries.filter((entry) => entry.bookmarkId === bookmarkId);
    },
    all() {
      return [...entries];
    },
  };
}
