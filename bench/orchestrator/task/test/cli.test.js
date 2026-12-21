import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("../bin/notes.js", import.meta.url).pathname;

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("CLI add/list/get/update/search/delete", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-cli-"));
  const data = join(dir, "notes.json");
  let res = run(["--data", data, "add", "--title", "Buy milk", "--body", "2%"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Added note_/);
  const id = res.stdout.match(/Added (\S+):/)[1];

  res = run(["--data", data, "list"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Buy milk/);

  res = run(["--data", data, "get", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /title: Buy milk/);

  res = run(["--data", data, "update", id, "--body", "Oat milk"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Updated/);

  res = run(["--data", data, "search", "oat"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Buy milk/);

  res = run(["--data", data, "delete", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Deleted/);
});

test("CLI reports errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-cli-"));
  const data = join(dir, "notes.json");
  let res = run(["list"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--data/);
  res = run(["--data", data, "get", "missing"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /not found/);
});
