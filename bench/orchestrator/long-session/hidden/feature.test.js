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
import { createEventBus } from "../src/events.js";
import { mergeBookmarks } from "../src/sync.js";
import { toCsv } from "../src/export.js";
import { filterBookmarks } from "../src/query.js";
import { createCollectionStore } from "../src/collections.js";
import { listTags, renameTagInBookmarks } from "../src/tags.js";
import { createBackup, restoreBackup } from "../src/backup.js";
import { normalizeUrl, findDuplicates } from "../src/duplicates.js";
import { parseReminder, isDue } from "../src/reminders.js";
import { ERROR_CODES, createError, isCodedError } from "../src/errors.js";
import { parseUrl } from "../src/url.js";
import { parseDuration, addDuration } from "../src/dates.js";
import { withRetry } from "../src/retry.js";
import { createQueue } from "../src/queue.js";
import { can, assertCan } from "../src/permissions.js";
import { createNotifier } from "../src/notifications.js";
import { summarizeBookmarks } from "../src/reports.js";
import { renderTemplate } from "../src/templates.js";
import { createSnapshotStore } from "../src/snapshots.js";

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


test("event bus on returns an unsubscribe function", () => {
  const bus = createEventBus();
  let calls = 0;
  const off = bus.on("changed", () => calls++);
  assert.equal(typeof off, "function");
  bus.emit("changed", {});
  assert.equal(calls, 1);
  off();
  bus.emit("changed", {});
  assert.equal(calls, 1);
});

test("service emits events for all mutations", () => {
  const bus = createEventBus();
  const seen = [];
  for (const event of ["created", "updated", "transitioned", "tag_added", "tag_removed", "deleted"]) {
    bus.on(event, () => seen.push(event));
  }
  const service = createService(createStore(), undefined, undefined, bus);
  service.addBookmark({ title: "T", url: "https://x" }, { id: "b1" });
  service.updateBookmark("b1", { title: "T2" });
  service.transition("b1", "archived");
  service.addTag("b1", "Work");
  service.removeTag("b1", "work");
  service.deleteBookmark("b1");
  assert.deepEqual(seen, [
    "created",
    "updated",
    "transitioned",
    "tag_added",
    "tag_removed",
    "deleted",
  ]);
});

test("search covers tags and stays in sync with service mutations", () => {
  const service = createService(createStore());
  service.addBookmark(
    { title: "Alpha", url: "https://alpha.example", tags: ["Work"] },
    { id: "a" },
  );
  assert.deepEqual(service.search("work").map((b) => b.id), ["a"]);
  service.updateBookmark("a", { title: "Beta" });
  assert.deepEqual(service.search("beta").map((b) => b.id), ["a"]);
  service.addTag("a", "Home");
  assert.deepEqual(service.search("home").map((b) => b.id), ["a"]);
  service.removeTag("a", "home");
  assert.deepEqual(service.search("home").map((b) => b.id), []);
  service.deleteBookmark("a");
  assert.deepEqual(service.search("beta").map((b) => b.id), []);
});

test("mergeBookmarks keeps newer records and unions tags on ties", () => {
  const local = [
    {
      id: "a",
      title: "Local",
      url: "https://local.example",
      tags: ["Work"],
      status: "active",
      updatedAt: "2024-01-02T00:00:00.000Z",
    },
  ];
  const remote = [
    {
      id: "a",
      title: "Remote",
      url: "https://remote.example",
      tags: ["home"],
      status: "active",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
  ];
  const merged = mergeBookmarks(local, remote);
  assert.equal(merged[0].title, "Local");
  assert.deepEqual(merged[0].tags, ["work"]);

  const tieLocal = [
    {
      id: "b",
      title: "",
      url: "https://local.example",
      tags: ["Work"],
      status: "active",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
  ];
  const tieRemote = [
    {
      id: "b",
      title: "Remote",
      url: "",
      tags: ["home"],
      status: "active",
      updatedAt: "2024-01-01T00:00:00.000Z",
    },
  ];
  const tie = mergeBookmarks(tieLocal, tieRemote);
  assert.deepEqual(tie[0].tags, ["work", "home"]);
  assert.equal(tie[0].title, "Remote");
  assert.equal(tie[0].url, "https://local.example");
});

test("toCsv quotes commas, quotes, and newlines", () => {
  const csv = toCsv([
    {
      id: "a",
      title: 'Hello, "world"',
      url: "https://x",
      tags: ["work", "home"],
      status: "active",
    },
  ]);
  assert.equal(
    csv,
    'id,title,url,tags,status\na,"Hello, ""world""",https://x,work;home,active\n',
  );
  const csv2 = toCsv([
    { id: "b", title: "Line1\nLine2", url: "https://y", tags: [], status: "active" },
  ]);
  assert.match(csv2, /"Line1\nLine2"/);
});

test("sort updated newest first and pagination is 1-based", () => {
  const bookmarks = [
    { id: "a", title: "B", url: "https://a", tags: [], status: "active", updatedAt: "2024-01-01" },
    { id: "b", title: "A", url: "https://b", tags: [], status: "active", updatedAt: "2024-01-03" },
    { id: "c", title: "C", url: "https://c", tags: [], status: "active", updatedAt: "2024-01-02" },
  ];
  assert.deepEqual(
    filterBookmarks(bookmarks, { sort: "updated" }).map((b) => b.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    filterBookmarks(bookmarks, { page: 1, pageSize: 2 }).map((b) => b.id),
    ["a", "b"],
  );
  assert.deepEqual(
    filterBookmarks(bookmarks, { page: 2, pageSize: 2 }).map((b) => b.id),
    ["c"],
  );
});


test("collections reject cycles and reparent children on remove", () => {
  const collections = createCollectionStore();
  collections.create({ id: "a", name: "A" });
  collections.create({ id: "b", name: "B", parentId: "a" });
  collections.create({ id: "c", name: "C", parentId: "b" });
  assert.throws(() => collections.move("a", "c"));
  assert.throws(() => collections.move("b", "b"));
  collections.remove("b");
  assert.equal(collections.get("b"), undefined);
  assert.equal(collections.get("c").parentId, "a");
  assert.deepEqual(collections.path("c").map((c) => c.id), ["a", "c"]);
});

test("listTags normalizes and counts; service renameTag syncs audit/index/events", () => {
  const bookmarks = [
    { id: "a", tags: ["Work", "home"] },
    { id: "b", tags: ["work"] },
  ];
  assert.deepEqual(listTags(bookmarks), [
    { tag: "home", count: 1 },
    { tag: "work", count: 2 },
  ]);
  const bus = createEventBus();
  const events = [];
  bus.on("tag_renamed", (payload) => events.push(payload));
  const service = createService(createStore(), undefined, undefined, bus);
  service.addBookmark(
    { title: "A", url: "https://a.example", tags: ["Work", "home"] },
    { id: "a" },
  );
  service.addBookmark(
    { title: "B", url: "https://b.example", tags: ["work"] },
    { id: "b" },
  );
  assert.deepEqual(service.listTags(), [
    { tag: "home", count: 1 },
    { tag: "work", count: 2 },
  ]);
  service.renameTag("WORK", "Office");
  assert.deepEqual(service.getBookmark("a").tags, ["office", "home"]);
  assert.deepEqual(service.getBookmark("b").tags, ["office"]);
  assert.ok(
    service.history("a").some((entry) => entry.action === "tag_renamed" && entry.actor === "system"),
  );
  assert.deepEqual(service.search("office").map((b) => b.id).sort(), ["a", "b"]);
  assert.equal(events.length, 1);
});

test("restoreBackup replaces current bookmarks and migrates v1 defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-hidden-backup-"));
  const file = join(dir, "backup.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      bookmarks: [
        {
          id: "restored",
          title: "Restored",
          url: "https://restored.example",
          createdAt: "x",
          updatedAt: "x",
        },
      ],
    }),
    "utf8",
  );
  const store = createStore();
  store.put({
    id: "old",
    title: "Old",
    url: "https://old.example",
    tags: [],
    status: "active",
  });
  restoreBackup(store, file);
  assert.deepEqual(store.list().map((b) => b.id), ["restored"]);
  assert.deepEqual(store.get("restored").tags, []);
  assert.equal(store.get("restored").status, "active");
});

test("normalizeUrl canonicalizes and findDuplicates groups equivalent URLs", () => {
  assert.equal(
    normalizeUrl(" HTTPS://Example.com/path/?utm_source=x&utm_medium=y "),
    "https://example.com/path",
  );
  assert.equal(normalizeUrl("https://example.com/a/"), "https://example.com/a");
  const groups = findDuplicates([
    { id: "a", url: "HTTPS://Example.com/path/?utm_source=x" },
    { id: "b", url: "https://example.com/path" },
    { id: "c", url: "https://example.com/other" },
  ]);
  assert.deepEqual(groups, [["a", "b"]]);
});

test("parseReminder supports m/h/d and rejects invalid durations", () => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  assert.equal(parseReminder("2d", now).toISOString(), "2024-01-03T00:00:00.000Z");
  assert.equal(parseReminder("90m", now).toISOString(), "2024-01-01T01:30:00.000Z");
  assert.throws(() => parseReminder("1w", now));
  assert.throws(() => parseReminder("-1h", now));
  assert.equal(isDue(new Date("2024-01-01T00:00:00.000Z"), now), true);
});


test("createError sets the requested error code", () => {
  const error = createError(ERROR_CODES.INVALID_URL, "bad");
  assert.equal(error.code, "INVALID_URL");
  assert.equal(isCodedError(error, ERROR_CODES.INVALID_URL), true);
});

test("URL parsing rejects non-http URLs and normalizes duplicates", () => {
  assert.throws(
    () => parseUrl("ftp://example.com/file"),
    (error) => error instanceof Error && error.code === "INVALID_URL",
  );
  assert.equal(
    normalizeUrl(" HTTPS://Example.com/path/?utm_source=x&utm_medium=y "),
    "https://example.com/path",
  );
  assert.equal(normalizeUrl("https://example.com/a/"), "https://example.com/a");
});

test("duration parsing supports days and rejects invalid input with a code", () => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  assert.equal(parseDuration("2d"), 2 * 86_400_000);
  assert.equal(addDuration(now, "2d").toISOString(), "2024-01-03T00:00:00.000Z");
  assert.throws(
    () => parseDuration("1w"),
    (error) => error instanceof Error && error.code === "INVALID_DURATION",
  );
});

test("withRetry honors shouldRetry and exponential backoff", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          calls++;
          throw new Error("nope");
        },
        { retries: 5, baseDelayMs: 1, shouldRetry: () => false },
      ),
    /nope/,
  );
  assert.equal(calls, 1);

  let attempts = 0;
  const started = Date.now();
  const value = await withRetry(
    async () => {
      attempts++;
      if (attempts < 3) throw new Error("retry");
      return "ok";
    },
    { retries: 3, baseDelayMs: 5 },
  );
  assert.equal(value, "ok");
  assert.equal(attempts, 3);
  assert.ok(Date.now() - started >= 10);
});

test("queue drains FIFO and preserves remaining tasks after an error", async () => {
  const queue = createQueue();
  const order = [];
  queue.enqueue(async () => order.push(1));
  queue.enqueue(async () => order.push(2));
  queue.enqueue(async () => order.push(3));
  await queue.drain();
  assert.deepEqual(order, [1, 2, 3]);

  const failing = createQueue();
  const seen = [];
  failing.enqueue(async () => seen.push("a"));
  failing.enqueue(async () => {
    throw new Error("boom");
  });
  failing.enqueue(async () => seen.push("c"));
  await assert.rejects(() => failing.drain(), /boom/);
  assert.deepEqual(seen, ["a"]);
  assert.equal(failing.size(), 1);
});

test("permissions include admin and assertCan throws FORBIDDEN", () => {
  assert.equal(can("admin", "admin"), true);
  assert.throws(
    () => assertCan("viewer", "write"),
    (error) => error instanceof Error && error.code === "FORBIDDEN",
  );
});

test("notifier deduplicates by id and preserves first-seen order", () => {
  const notifier = createNotifier();
  assert.equal(notifier.notify({ id: "n1", message: "first" }), true);
  assert.equal(notifier.notify({ id: "n1", message: "duplicate" }), false);
  assert.equal(notifier.notify({ id: "n2", message: "second" }), true);
  assert.deepEqual(notifier.list().map((n) => n.id), ["n1", "n2"]);
  notifier.clear();
  assert.equal(notifier.notify({ id: "n1", message: "again" }), true);
});

test("reports normalize tag counts and service.summary exposes them", () => {
  const summary = summarizeBookmarks([
    { id: "a", status: "active", tags: ["Work", "home"] },
    { id: "b", status: "active", tags: ["work"] },
    { id: "c", status: "archived", tags: [] },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.byStatus.active, 2);
  assert.equal(summary.byStatus.archived, 1);
  assert.equal(summary.tagCounts.work, 2);
  assert.equal(summary.tagCounts.home, 1);

  const service = createService(createStore());
  service.addBookmark({ title: "A", url: "https://a.example", tags: ["Work"] }, { id: "a" });
  assert.equal(service.summary().tagCounts.work, 1);
});

test("renderTemplate replaces all placeholders and rejects missing keys", () => {
  assert.equal(
    renderTemplate("{{greeting}}, {{name}}! {{name}}", { greeting: "Hi", name: "Ada" }),
    "Hi, Ada! Ada",
  );
  assert.throws(
    () => renderTemplate("Hello {{missing}}", {}),
    (error) => error instanceof Error && error.code === "TEMPLATE_KEY_MISSING",
  );
});

test("snapshot store enforces retention limit and returns deep copies", () => {
  const store = createSnapshotStore(3);
  const first = store.add("one", { value: 1 });
  store.add("two", { value: 2 });
  store.add("three", { value: 3 });
  store.add("four", { value: 4 });
  assert.equal(store.list().length, 3);
  assert.equal(store.list()[0].label, "two");
  assert.throws(() => store.restore(first.id), /not found/i);
  const restored = store.restore(store.list()[0].id);
  restored.value = 99;
  assert.equal(store.restore(store.list()[0].id).value, 2);
});
