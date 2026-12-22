export function filterBookmarks(bookmarks, { tag, query, status } = {}) {
  let result = [...bookmarks];
  if (status !== undefined) {
    result = result.filter((bookmark) => bookmark.status === status);
  }

  const hasTag = tag !== undefined && tag !== null && String(tag).trim();
  const hasQuery = query !== undefined && query !== null && String(query).trim();

  if (hasTag && hasQuery) {
    const t = String(tag).trim();
    const q = String(query).toLowerCase();
    // BUG: combines tag and query with OR instead of AND.
    result = result.filter(
      (bookmark) =>
        (Array.isArray(bookmark.tags) && bookmark.tags.includes(t)) ||
        bookmark.title.toLowerCase().includes(q) ||
        bookmark.url.toLowerCase().includes(q),
    );
  } else if (hasTag) {
    const t = String(tag).trim();
    // BUG: case-sensitive tag match.
    result = result.filter(
      (bookmark) => Array.isArray(bookmark.tags) && bookmark.tags.includes(t),
    );
  } else if (hasQuery) {
    const q = String(query).toLowerCase();
    // BUG: query does not search tags.
    result = result.filter(
      (bookmark) =>
        bookmark.title.toLowerCase().includes(q) || bookmark.url.toLowerCase().includes(q),
    );
  }

  return result;
}
