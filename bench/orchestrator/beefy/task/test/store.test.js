import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store/store.js";
import { createFileStore } from "../src/store/file-store.js";

test("in-memory store supports issues and comments", () => {
  const store = createStore();
  store.putIssue({ id: "i1", title: "A", description: "", priority: "medium", status: "open", createdAt: "x", updatedAt: "x" });
  store.putComment({ id: "c1", issueId: "i1", author: "a", body: "b", createdAt: "x" });
  assert.equal(store.listIssues().length, 1);
  assert.equal(store.listComments("i1").length, 1);
  store.removeIssue("i1");
  assert.equal(store.listIssues().length, 0);
  assert.equal(store.listComments("i1").length, 0);
});

test("file store persists version 1 data", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-store-"));
  const file = join(dir, "issues.json");
  const store = createFileStore(file);
  store.putIssue({ id: "i1", title: "A", description: "", priority: "medium", status: "open", createdAt: "x", updatedAt: "x" });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.issues.length, 1);
  const reloaded = createFileStore(file);
  assert.equal(reloaded.getIssue("i1").title, "A");
});
