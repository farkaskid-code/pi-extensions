export function mergeBookmarks(local, remote) {
  const byId = new Map();
  for (const bookmark of local) byId.set(bookmark.id, bookmark);
  for (const bookmark of remote) {
    const existing = byId.get(bookmark.id);
    if (!existing) {
      byId.set(bookmark.id, bookmark);
      continue;
    }
    // BUG: always prefers remote and drops local tags, ignoring updatedAt.
    byId.set(bookmark.id, { ...existing, ...bookmark });
  }
  return [...byId.values()];
}
