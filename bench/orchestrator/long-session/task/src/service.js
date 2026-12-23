import { createBookmark, updateBookmark } from "./model.js";
import { createAuditLog } from "./audit.js";
import { filterBookmarks } from "./query.js";
import { createSearchIndex } from "./search-index.js";
import { createEventBus } from "./events.js";
import { listTags as listTagsFromBookmarks, renameTagInBookmarks } from "./tags.js";
import { findDuplicates as findDuplicateGroups } from "./duplicates.js";
import { summarizeBookmarks } from "./reports.js";

export function createService(
  store,
  audit = createAuditLog(),
  index = createSearchIndex(),
  events = createEventBus(),
) {
  function getBookmark(id) {
    const bookmark = store.get(id);
    if (!bookmark) throw new Error(`Bookmark not found: ${id}`);
    return bookmark;
  }

  function addBookmark(input, options = {}) {
    const bookmark = createBookmark(input, options);
    store.put(bookmark);
    index.upsert(bookmark);
    audit.record({
      bookmarkId: bookmark.id,
      action: "created",
      actor: options.actor,
      details: { title: bookmark.title },
    });
    events.emit("created", bookmark);
    return bookmark;
  }

  function updateBookmarkById(id, patch, options = {}) {
    const existing = getBookmark(id);
    const candidate = { ...existing, ...patch };
    store.put(candidate);
    const updated = updateBookmark(existing, patch, options);
    store.put(updated);
    audit.record({
      bookmarkId: id,
      action: "updated",
      actor: options.actor,
      details: {},
    });
    events.emit("updated", updated);
    return updated;
  }

  function deleteBookmark(id) {
    if (!store.remove(id)) throw new Error(`Bookmark not found: ${id}`);
    events.emit("deleted", { id });
  }

  function transition(id, status, options = {}) {
    const bookmark = getBookmark(id);
    const updated = {
      ...bookmark,
      status,
      updatedAt: options.now ?? new Date().toISOString(),
    };
    store.put(updated);
    index.upsert(updated);
    audit.record({
      bookmarkId: id,
      action: "transitioned",
      actor: options.actor,
      details: { from: bookmark.status, to: status },
    });
    events.emit("transitioned", updated);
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
    events.emit("tag_added", updated);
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
    events.emit("tag_removed", updated);
    return updated;
  }

  function list(options = {}) {
    return filterBookmarks(store.list(), options);
  }

  function listTags() {
    return listTagsFromBookmarks(store.list());
  }

  function renameTag(oldTag, newTag, options = {}) {
    const updated = renameTagInBookmarks(store.list(), oldTag, newTag);
    for (const bookmark of updated) store.put(bookmark);
    return updated;
  }

  function findDuplicates() {
    return findDuplicateGroups(store.list());
  }

  function summary() {
    return summarizeBookmarks(store.list());
  }

  function search(query) {
    return index
      .search(query)
      .map((id) => store.get(id))
      .filter(Boolean);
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
    listTags,
    renameTag,
    findDuplicates,
    summary,
    search,
    history,
  };
}
