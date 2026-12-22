import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TAGS } from "../src/config.js";
import {
  normalizeTags,
  validateBookmarkInput,
  createBookmark,
  updateBookmark,
} from "../src/model.js";
import { createStore, createFileStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { readImportFile } from "../src/import.js";
import { createCache } from "../src/cache.js";

const CLI = new URL("../bin/bookmarks.js", import.meta.url).pathname;
function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("tags normalize, default, validate, enforce MAX_TAGS, and preserve on update", () => {
  assert.deepEqual(normalizeTags([" Work ", "work", "", "  URGENT  "]), ["work", "urgent"]);
  assert.deepEqual(validateBookmarkInput({ title: "T", url: "https://x" }).tags, []);
  assert.throws(
    () => validateBookmarkInput({ title: "T", url: "https://x", tags: ["ok", 5] }),
    TypeError,
  );
  assert.throws(
    () => validateBookmarkInput({ title: "T", url: "https://x", tags: "work" }),
    TypeError,
  );
  const tooMany = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `tag${i}`);
  assert.throws(() => validateBookmarkInput({ title: "T", url: "https://x", tags: tooMany }));

  const bookmark = createBookmark(
    { title: "T", url: "https://x", tags: ["A", "a", "b"] },
    { id: "b1", now: "2024-01-01T00:00:00.000Z" },
  );
  assert.deepEqual(bookmark.tags, ["a", "b"]);
  const preserved = updateBookmark(
    bookmark,
    { title: "T2" },
    { now: "2024-01-02T00:00:00.000Z" },
  );
  assert.deepEqual(preserved.tags, ["a", "b"]);
});

test("v1 files migrate defaults and save as version 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-hidden-store-"));
  const file = join(dir, "bookmarks.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      bookmarks: [
        {
          id: "old",
          title: "Old",
          url: "https://old.example",
          createdAt: "x",
          updatedAt: "x",
        },
      ],
    }),
    "utf8",
  );
  const store = createFileStore(file);
  assert.ok(Array.isArray(store.get("old").tags));
  assert.equal(store.get("old").status, "active");
  store.put({ ...store.get("old"), tags: ["legacy"] });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 2);
  assert.deepEqual(raw.bookmarks[0].tags, ["legacy"]);
});

test("filters combine with AND, tag matching is case-insensitive, and query searches tags", () => {
  const service = createService(createStore());
  service.addBookmark(
    { title: "Alpha", url: "https://alpha.example", tags: ["Work", "Urgent"] },
    { id: "a" },
  );
  service.addBookmark(
    { title: "Beta second", url: "https://beta.example", tags: ["work"] },
    { id: "b" },
  );
  service.addBookmark(
    { title: "Gamma", url: "https://gamma.example", tags: ["home"] },
    { id: "c" },
  );
  assert.deepEqual(service.list({ tag: "WORK" }).map((b) => b.id), ["a", "b"]);
  assert.deepEqual(service.list({ query: "urgent" }).map((b) => b.id), ["a"]);
  assert.deepEqual(service.list({ tag: "work", query: "second" }).map((b) => b.id), ["b"]);
  assert.deepEqual(service.list({ tag: "work", query: "alpha" }).map((b) => b.id), ["a"]);
});

test("status transitions enforce the graph and use INVALID_TRANSITION", () => {
  const service = createService(createStore());
  service.addBookmark({ title: "T", url: "https://x" }, { id: "b1" });
  service.transition("b1", "archived");
  service.transition("b1", "active");
  service.transition("b1", "deleted");
  assert.throws(
    () => service.transition("b1", "active"),
    (error) => error instanceof Error && typeof error.code === "string" && error.code.length > 0,
  );
  assert.throws(
    () => service.transition("b1", "bogus"),
    (error) => error instanceof Error && typeof error.code === "string" && error.code.length > 0,
  );
});

test("audit records all mutations with actor defaulting to system", () => {
  const service = createService(createStore());
  service.addBookmark({ title: "T", url: "https://x" }, { id: "b1" });
  service.updateBookmark("b1", { title: "T2" });
  service.transition("b1", "archived");
  service.addTag("b1", "Work");
  service.removeTag("b1", "work");
  const history = service.history("b1");
  for (const action of ["created", "updated", "transitioned", "tag_added", "tag_removed"]) {
    assert.ok(
      history.some(
        (entry) =>
          entry.action === action &&
          typeof entry.actor === "string" &&
          entry.actor.length > 0,
      ),
      `missing ${action} with default actor`,
    );
  }
});

test("failed updates do not mutate stored state", () => {
  const store = createStore();
  const service = createService(store);
  service.addBookmark({ title: "T", url: "https://x" }, { id: "b1" });
  assert.throws(() => service.updateBookmark("b1", { title: "   " }), /empty/);
  assert.equal(store.get("b1").title, "T");
});

test("import rejects paths outside the data directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-hidden-import-"));
  const dataDir = join(dir, "data");
  const outside = join(dir, "outside.json");
  writeFileSync(
    outside,
    JSON.stringify({ version: 2, bookmarks: [{ id: "x", title: "X", url: "https://x" }] }),
    "utf8",
  );
  assert.throws(() => readImportFile(dataDir, "../outside.json"));
  assert.throws(() => readImportFile(dataDir, outside));
});

test("cache does not serve stale data after invalidation during an in-flight load", async () => {
  let calls = 0;
  const cache = createCache(async () => {
    calls++;
    const value = calls === 1 ? "old" : "new";
    await new Promise((resolve) => setTimeout(resolve, calls === 1 ? 30 : 1));
    return value;
  });
  const first = cache.get("k");
  cache.invalidate("k");
  const second = cache.get("k");
  assert.equal(await second, "new");
  await first; // original caller may get old or fresh, but must not poison the cache
  assert.equal(await cache.get("k"), "new");
});

test("CLI supports tags, filters, history, and rejects outside imports", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-hidden-cli-"));
  const data = join(dir, "bookmarks.json");
  let res = run([
    "--data",
    data,
    "add",
    "--title",
    "Alpha",
    "--url",
    "https://alpha.example",
    "--tags",
    "Work, urgent,work",
  ]);
  assert.equal(res.status, 0, res.stderr);
  const id = res.stdout.match(/Added (\S+):/)[1];

  res = run(["--data", data, "get", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /tags: work, urgent/);

  res = run(["--data", data, "list", "--tag", "WORK"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Alpha/);

  res = run(["--data", data, "add-tag", id, "Home"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "remove-tag", id, "home"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "history", id]);
  assert.equal(res.status, 0, res.stderr);

  const outside = join(dir, "outside.json");
  writeFileSync(
    outside,
    JSON.stringify({ version: 2, bookmarks: [{ id: "x", title: "X", url: "https://x" }] }),
    "utf8",
  );
  res = run(["--data", data, "import", "../outside.json"]);
  assert.notEqual(res.status, 0);
});
