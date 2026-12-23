import { normalizeUrl } from "./url.js";

export { normalizeUrl };

export function findDuplicates(bookmarks) {
  const groups = new Map();
  for (const bookmark of bookmarks) {
    const key = normalizeUrl(bookmark.url);
    const ids = groups.get(key) ?? [];
    ids.push(bookmark.id);
    groups.set(key, ids);
  }
  return [...groups.values()].filter((ids) => ids.length > 1);
}
