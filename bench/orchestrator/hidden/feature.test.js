import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateNoteInput, createNote, updateNote } from "../src/model.js";
import { createStore, createFileStore } from "../src/store.js";
import { createService } from "../src/service.js";

const CLI = new URL("../bin/notes.js", import.meta.url).pathname;

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("tags normalize trim/lowercase/dedupe/drop empty", () => {
  const input = validateNoteInput({
    title: "T",
    tags: [" Work ", "work", "", "  URGENT  "],
  });
  assert.deepEqual(input.tags, ["work", "urgent"]);
});

test("tags default to empty array and reject non-string tags", () => {
  assert.deepEqual(validateNoteInput({ title: "T" }).tags, []);
  assert.throws(() => validateNoteInput({ title: "T", tags: ["ok", 5] }), TypeError);
  assert.throws(() => validateNoteInput({ title: "T", tags: "work" }), TypeError);
});

test("createNote includes tags and updateNote preserves/updates tags", () => {
  const note = createNote(
    { title: "T", tags: ["A", "a", "b"] },
    { id: "n1", now: "2024-01-01T00:00:00.000Z" },
  );
  assert.deepEqual(note.tags, ["a", "b"]);
  const preserved = updateNote(note, { title: "T2" }, { now: "2024-01-02T00:00:00.000Z" });
  assert.deepEqual(preserved.tags, ["a", "b"]);
  const updated = updateNote(note, { tags: [" C ", "c"] }, { now: "2024-01-02T00:00:00.000Z" });
  assert.deepEqual(updated.tags, ["c"]);
});

test("v1 file without tags loads with empty tags and saves v2", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-hidden-"));
  const file = join(dir, "notes.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      notes: [{ id: "old", title: "Old", body: "Body", createdAt: "x", updatedAt: "x" }],
    }),
    "utf8",
  );
  const store = createFileStore(file);
  assert.deepEqual(store.get("old").tags, []);
  store.put({ ...store.get("old"), tags: ["legacy"] });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 2);
  assert.deepEqual(raw.notes[0].tags, ["legacy"]);
});

test("service filters by tag and query with AND and searches tags", () => {
  const service = createService(createStore());
  service.addNote({ title: "Alpha", body: "first", tags: ["Work", "Urgent"] }, { id: "a" });
  service.addNote({ title: "Beta", body: "second", tags: ["work"] }, { id: "b" });
  service.addNote({ title: "Gamma", body: "third", tags: ["home"] }, { id: "c" });
  assert.deepEqual(service.listNotes({ tag: "WORK" }).map((n) => n.id), ["a", "b"]);
  assert.deepEqual(service.listNotes({ query: "urgent" }).map((n) => n.id), ["a"]);
  assert.deepEqual(service.listNotes({ tag: "work", query: "second" }).map((n) => n.id), ["b"]);
  assert.deepEqual(service.searchNotes("home").map((n) => n.id), ["c"]);
});

test("CLI supports tags, tag filter, query filter, and search by tag", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-hidden-cli-"));
  const data = join(dir, "notes.json");
  let res = run(["--data", data, "add", "--title", "Alpha", "--body", "first", "--tags", "Work, urgent,work"]);
  assert.equal(res.status, 0, res.stderr);
  const id = res.stdout.match(/Added (\S+):/)[1];
  res = run(["--data", data, "add", "--title", "Beta", "--body", "second", "--tags", "home"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "list", "--tag", "WORK"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Alpha/);
  assert.doesNotMatch(res.stdout, /Beta/);
  res = run(["--data", data, "list", "--tag", "work", "--query", "first"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Alpha/);
  res = run(["--data", data, "search", "urgent"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Alpha/);
  res = run(["--data", data, "update", id, "--tags", "new, New"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "get", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /tags: new/);
});

test("CLI loads v1 data without tags", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-hidden-cli-"));
  const data = join(dir, "notes.json");
  writeFileSync(
    data,
    JSON.stringify({
      version: 1,
      notes: [{ id: "old", title: "Old", body: "Body", createdAt: "x", updatedAt: "x" }],
    }),
    "utf8",
  );
  let res = run(["--data", data, "list"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Old/);
  res = run(["--data", data, "get", "old"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /tags: -/);
});
