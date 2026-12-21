import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, createFileStore } from "../src/store.js";

test("in-memory store supports put/get/list/remove", () => {
  const store = createStore();
  store.put({ id: "a", title: "A", body: "" });
  store.put({ id: "b", title: "B", body: "" });
  assert.equal(store.get("a").title, "A");
  assert.equal(store.list().length, 2);
  assert.equal(store.remove("a"), true);
  assert.equal(store.remove("a"), false);
  assert.equal(store.list().length, 1);
});

test("file store loads and persists notes", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-store-"));
  const file = join(dir, "notes.json");
  const store = createFileStore(file);
  store.put({ id: "a", title: "A", body: "body" });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.notes.length, 1);
  const reloaded = createFileStore(file);
  assert.equal(reloaded.get("a").title, "A");
});

test("file store rejects invalid JSON shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-store-"));
  const file = join(dir, "bad.json");
  writeFileSync(file, JSON.stringify({ version: 1 }), "utf8");
  assert.throws(() => createFileStore(file), /Invalid store file/);
});
