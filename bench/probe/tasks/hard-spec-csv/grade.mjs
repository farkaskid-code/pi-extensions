import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv } from "./src/csv.js";

test("escaped quotes", () => {
  assert.deepEqual(parseCsv('"a""b",c'), [['a"b', 'c']]);
});
test("newline inside quotes", () => {
  assert.deepEqual(parseCsv('"a\\nb",c'), [['a\\nb', 'c']]);
});
test("crlf and trailing newline", () => {
  assert.deepEqual(parseCsv("a,b\\r\\n1,2\\r\\n"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv("a,b\\n"), [["a", "b"]]);
});
test("empty input and empty fields", () => {
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("a,,c"), [["a", "", "c"]]);
  assert.deepEqual(parseCsv('""'), [[""]]);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-600)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
