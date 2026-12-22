export function filterBookmarks(
  bookmarks,
  { tag, query, status, sort, page, pageSize } = {},
) {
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

  if (sort === "title") {
    result.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sort === "updated") {
    // BUG: ascending instead of newest-first.
    result.sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
  }

  if (page !== undefined || pageSize !== undefined) {
    const p = page ?? 1;
    const size = pageSize ?? 10;
    // BUG: treats page as 0-based instead of 1-based.
    result = result.slice(p * size, (p + 1) * size);
  }

  return result;
}
