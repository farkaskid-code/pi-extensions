import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { diffLines } from "./src/diff.js";

test("delete and insert", () => {
  assert.deepEqual(diffLines(["a", "b"], ["a", "c"]), [
    { type: "equal", value: "a" },
    { type: "insert", value: "c" },
    { type: "delete", value: "b" },
  ]);
});
test("insert only and delete only", () => {
  assert.deepEqual(diffLines([], ["x"]), [{ type: "insert", value: "x" }]);
  assert.deepEqual(diffLines(["x"], []), [{ type: "delete", value: "x" }]);
});
test("tie break", () => {
  assert.deepEqual(diffLines(["a", "b"], ["b", "a"]), [
    { type: "insert", value: "b" },
    { type: "equal", value: "a" },
    { type: "delete", value: "b" },
  ]);
});
test("subsequence", () => {
  assert.deepEqual(diffLines(["a", "b", "c"], ["a", "c"]), [
    { type: "equal", value: "a" },
    { type: "delete", value: "b" },
    { type: "equal", value: "c" },
  ]);
  assert.deepEqual(diffLines(["a", "b", "c"], ["a", "x", "c"]), [
    { type: "equal", value: "a" },
    { type: "insert", value: "x" },
    { type: "delete", value: "b" },
    { type: "equal", value: "c" },
  ]);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1000)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
