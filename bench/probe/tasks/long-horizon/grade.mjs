import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const cli = path.resolve("src/todo.js");
const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });

test("done, remove, clear, ids", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "todo-h-"));
  try {
    assert.equal(run(dir, "add", "a").status, 0);
    assert.equal(run(dir, "add", "b").status, 0);
    assert.equal(run(dir, "add", "c").status, 0);
    assert.equal(run(dir, "done", "2").status, 0);
    assert.equal(run(dir, "list").stdout, "1 [ ] a\\n2 [x] b\\n3 [ ] c\\n");
    assert.equal(run(dir, "remove", "1").status, 0);
    assert.equal(run(dir, "list").stdout, "2 [x] b\\n3 [ ] c\\n");
    assert.equal(run(dir, "add", "d").stdout.trim(), "4");
    assert.equal(run(dir, "clear").status, 0);
    assert.equal(run(dir, "list").stdout, "");
    assert.equal(run(dir, "add", "e").stdout.trim(), "5");
    assert.equal(run(dir, "list").stdout, "5 [ ] e\\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1500)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
