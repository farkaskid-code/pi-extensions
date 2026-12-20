import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const cli = path.resolve("src/todo.js");

function run(cwd, ...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
}

test("add and list", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "todo-"));
  try {
    assert.equal(run(dir, "add", "buy milk").status, 0);
    assert.equal(run(dir, "add", "walk dog").status, 0);
    const list = run(dir, "list");
    assert.equal(list.status, 0);
    assert.equal(list.stdout, "1 [ ] buy milk\n2 [ ] walk dog\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
