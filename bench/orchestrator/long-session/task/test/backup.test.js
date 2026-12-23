import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { createBackup, restoreBackup } from "../src/backup.js";

test("backup and restore round-trip bookmarks", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-backup-"));
  const file = join(dir, "backup.json");
  const source = createStore();
  source.put({ id: "a", title: "A", url: "https://a", tags: ["work"], status: "active" });
  createBackup(source, file);
  const target = createStore();
  restoreBackup(target, file);
  assert.equal(target.list().length, 1);
  assert.equal(target.get("a").title, "A");
});
