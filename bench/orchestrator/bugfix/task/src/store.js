import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function createStore(initialBookmarks = []) {
  const bookmarks = new Map();
  for (const bookmark of initialBookmarks) bookmarks.set(bookmark.id, bookmark);

  return {
    list() {
      return [...bookmarks.values()];
    },
    get(id) {
      return bookmarks.get(id);
    },
    put(bookmark) {
      bookmarks.set(bookmark.id, bookmark);
    },
    remove(id) {
      return bookmarks.delete(id);
    },
    save(filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      // BUG: writes version 1 instead of DATA_VERSION (2).
      writeFileSync(
        filePath,
        `${JSON.stringify({ version: 1, bookmarks: [...bookmarks.values()] }, null, 2)}\n`,
        "utf8",
      );
    },
    load(filePath) {
      const raw = JSON.parse(readFileSync(filePath, "utf8"));
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.bookmarks)) {
        throw new Error("Invalid store file");
      }
      bookmarks.clear();
      for (const bookmark of raw.bookmarks) {
        if (bookmark && typeof bookmark === "object" && typeof bookmark.id === "string") {
          // BUG: no v1 migration defaults for tags/status/audit.
          bookmarks.set(bookmark.id, bookmark);
        }
      }
    },
  };
}

export function createFileStore(filePath) {
  const store = createStore();
  if (existsSync(filePath)) store.load(filePath);
  return {
    ...store,
    put(bookmark) {
      store.put(bookmark);
      store.save(filePath);
    },
    remove(id) {
      const removed = store.remove(id);
      if (removed) store.save(filePath);
      return removed;
    },
  };
}
