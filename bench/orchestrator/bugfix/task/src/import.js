import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function readImportFile(dataDir, filePath) {
  const base = resolve(dataDir);
  // BUG: no containment check; allows paths outside dataDir.
  const target = resolve(base, filePath);
  const raw = JSON.parse(readFileSync(target, "utf8"));
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.bookmarks)) {
    throw new Error("Invalid import file");
  }
  return raw.bookmarks;
}
