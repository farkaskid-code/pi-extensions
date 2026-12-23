import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, createFileStore } from "../src/store.js";

test("in-memory store supports put/get/list/remove", () => {
  const store = createStore();
  store.put({ id: "a", title: "A", url: "https://a", tags: [], status: "active" });
  store.put({ id: "b", title: "B", url: "https://b", tags: [], status: "active" });
  assert.equal(store.get("a").title, "A");
  assert.equal(store.list().length, 2);
  assert.equal(store.remove("a"), true);
  assert.equal(store.remove("a"), false);
  assert.equal(store.list().length, 1);
});

test("file store loads and persists bookmarks", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-store-"));
  const file = join(dir, "bookmarks.json");
  const store = createFileStore(file);
  store.put({
    id: "a",
    title: "A",
    url: "https://a",
    tags: ["work"],
    status: "active",
  });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.bookmarks.length, 1);
  const reloaded = createFileStore(file);
  assert.equal(reloaded.get("a").title, "A");
  assert.deepEqual(reloaded.get("a").tags, ["work"]);
});

test("file store rejects invalid JSON shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-store-"));
  const file = join(dir, "bad.json");
  writeFileSync(file, JSON.stringify({ version: 2 }), "utf8");
  assert.throws(() => createFileStore(file), /Invalid store file/);
});
