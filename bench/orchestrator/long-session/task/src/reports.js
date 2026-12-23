export function summarizeBookmarks(bookmarks) {
  const byStatus = {};
  const tagCounts = {};
  for (const bookmark of bookmarks) {
    byStatus[bookmark.status] = (byStatus[bookmark.status] ?? 0) + 1;
    for (const tag of bookmark.tags ?? []) {
      tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    }
  }
  return { total: bookmarks.length, byStatus, tagCounts };
}
