import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { run } from "./src/mini.js";

test("precedence and parens", () => {
  assert.deepEqual(run("print 2 + 3 * 4; print (2 + 3) * 4;"), [14, 20]);
});
test("if else", () => {
  assert.deepEqual(run("let x = 3; if (x > 2) { print 1; } else { print 0; }"), [1]);
  assert.deepEqual(run("let x = 1; if (x > 2) { print 1; } else { print 0; }"), [0]);
});
test("while loop", () => {
  assert.deepEqual(run("let i = 0; let s = 0; while (i < 5) { i = i + 1; s = s + i; } print s;"), [15]);
});
test("comparisons", () => {
  assert.deepEqual(run("print 1 < 2; print 2 <= 2; print 3 == 3; print 3 != 4;"), [1, 1, 1, 1]);
  assert.deepEqual(run("print 2 > 3; print 2 >= 3;"), [0, 0]);
});
test("errors", () => {
  assert.throws(() => run("print x;"), Error);
  assert.throws(() => run("x = 1;"), Error);
  assert.throws(() => run("print 1 / 0;"), Error);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1000)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
