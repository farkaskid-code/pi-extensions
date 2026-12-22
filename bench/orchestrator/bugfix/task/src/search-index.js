export function createSearchIndex() {
  const docs = new Map();

  function upsert(bookmark) {
    // BUG: tags are not indexed.
    docs.set(bookmark.id, `${bookmark.title} ${bookmark.url}`.toLowerCase());
  }

  return {
    rebuild(bookmarks) {
      docs.clear();
      for (const bookmark of bookmarks) upsert(bookmark);
    },
    upsert,
    remove(id) {
      docs.delete(id);
    },
    search(query) {
      const q = String(query).toLowerCase();
      return [...docs.entries()]
        .filter(([, text]) => text.includes(q))
        .map(([id]) => id);
    },
  };
}
