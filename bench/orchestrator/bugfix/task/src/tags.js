import { normalizeTags } from "./model.js";

export function listTags(bookmarks) {
  const counts = new Map();
  for (const bookmark of bookmarks) {
    for (const tag of bookmark.tags ?? []) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

export function renameTagInBookmarks(bookmarks, oldTag, newTag) {
  const from = String(oldTag).trim();
  const to = String(newTag).trim();
  return bookmarks.map((bookmark) => {
    if (!Array.isArray(bookmark.tags) || !bookmark.tags.includes(from)) return bookmark;
    const tags = bookmark.tags.map((tag) => (tag === from ? to : tag));
    return { ...bookmark, tags };
  });
}

export function mergeTagsInBookmarks(bookmarks, fromTag, toTag) {
  return renameTagInBookmarks(bookmarks, fromTag, toTag);
}

export function normalizeTagList(tags) {
  return normalizeTags(tags);
}
