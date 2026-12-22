import { createBookmark, updateBookmark, validateBookmarkInput } from "./model.js";
import { createAuditLog } from "./audit.js";
import { filterBookmarks } from "./query.js";

export function createService(store, audit = createAuditLog()) {
  function getBookmark(id) {
    const bookmark = store.get(id);
    if (!bookmark) throw new Error(`Bookmark not found: ${id}`);
    return bookmark;
  }

  function addBookmark(input, options = {}) {
    const bookmark = createBookmark(input, options);
    store.put(bookmark);
    audit.record({
      bookmarkId: bookmark.id,
      action: "created",
      actor: options.actor,
      details: { title: bookmark.title },
    });
    return bookmark;
  }

  function updateBookmarkById(id, patch, options = {}) {
    const existing = getBookmark(id);
    const candidate = { ...existing, ...patch };
    // BUG: mutates store before validation; failed updates corrupt state.
    store.put(candidate);
    const updated = updateBookmark(existing, patch, options);
    store.put(updated);
    audit.record({
      bookmarkId: id,
      action: "updated",
      actor: options.actor,
      details: {},
    });
    return updated;
  }

  function deleteBookmark(id) {
    if (!store.remove(id)) throw new Error(`Bookmark not found: ${id}`);
  }

  function transition(id, status, options = {}) {
    const bookmark = getBookmark(id);
    // BUG: no validation of allowed transitions or unknown statuses.
    const updated = {
      ...bookmark,
      status,
      updatedAt: options.now ?? new Date().toISOString(),
    };
    store.put(updated);
    audit.record({
      bookmarkId: id,
      action: "transitioned",
      actor: options.actor,
      details: { from: bookmark.status, to: status },
    });
    return updated;
  }

  function addTag(id, tag, options = {}) {
    const bookmark = getBookmark(id);
    const updated = updateBookmark(
      bookmark,
      { tags: [...(bookmark.tags ?? []), tag] },
      options,
    );
    store.put(updated);
    audit.record({
      bookmarkId: id,
      action: "tag_added",
      actor: options.actor,
      details: { tag },
    });
    return updated;
  }

  function removeTag(id, tag, options = {}) {
    const bookmark = getBookmark(id);
    const updated = updateBookmark(
      bookmark,
      { tags: (bookmark.tags ?? []).filter((entry) => entry !== tag) },
      options,
    );
    store.put(updated);
    // BUG: missing tag_removed audit entry.
    return updated;
  }

  function list(options = {}) {
    return filterBookmarks(store.list(), options);
  }

  function history(id) {
    return audit.list(id);
  }

  return {
    addBookmark,
    getBookmark,
    updateBookmark: updateBookmarkById,
    deleteBookmark,
    transition,
    addTag,
    removeTag,
    list,
    history,
  };
}
