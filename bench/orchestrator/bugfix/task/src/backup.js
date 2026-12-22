import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DATA_VERSION } from "./config.js";

export function createBackup(store, filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(
    filePath,
    `${JSON.stringify({ version: DATA_VERSION, bookmarks: store.list() }, null, 2)}\n`,
    "utf8",
  );
}

export function restoreBackup(store, filePath) {
  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.bookmarks)) {
    throw new Error("Invalid backup file");
  }
  for (const bookmark of raw.bookmarks) {
    if (bookmark && typeof bookmark === "object" && typeof bookmark.id === "string") {
      store.put(bookmark);
    }
  }
  return store.list();
}
