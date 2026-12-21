import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("../bin/issues.js", import.meta.url).pathname;
function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("CLI create/list/show/update/close/reopen/comment/search/delete", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-cli-"));
  const data = join(dir, "issues.json");
  let res = run(["--data", data, "create", "--title", "Fix login", "--description", "auth bug", "--priority", "high"]);
  assert.equal(res.status, 0, res.stderr);
  const id = res.stdout.match(/Created (\S+):/)[1];
  res = run(["--data", data, "list"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Fix login/);
  res = run(["--data", data, "show", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /priority: high/);
  res = run(["--data", data, "update", id, "--priority", "low"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "close", id]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "reopen", id]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "comment", id, "--author", "alice", "--body", "looks good"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "comments", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /alice/);
  res = run(["--data", data, "search", "auth"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Fix login/);
  res = run(["--data", data, "delete", id]);
  assert.equal(res.status, 0, res.stderr);
});

test("CLI reports errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-cli-"));
  const data = join(dir, "issues.json");
  let res = run(["list"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--data/);
  res = run(["--data", data, "show", "missing"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /not found/);
});
