import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseQuery } from "./src/alpha.js";
import { chunk } from "./src/beta.js";
import { formatBytes } from "./src/gamma.js";
import { titleCase } from "./src/delta.js";

test("alpha edge cases", () => {
  assert.deepEqual(parseQuery(""), {});
  assert.deepEqual(parseQuery("a=hello%20world&flag&a=2"), { a: "2", flag: "" });
  assert.deepEqual(parseQuery("a=1&&b=2"), { a: "1", b: "2" });
});
test("beta edge cases", () => {
  assert.deepEqual(chunk([], 3), []);
  assert.deepEqual(chunk([1, 2], 5), [[1, 2]]);
  for (const bad of [0, -1, 1.5]) assert.throws(() => chunk([1], bad), Error);
});
test("gamma edge cases", () => {
  assert.equal(formatBytes(500), "500 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(1048576), "1 MB");
  assert.equal(formatBytes(1073741824), "1 GB");
});
test("delta edge cases", () => {
  assert.equal(titleCase("  hELLO   wORLD  "), "Hello World");
  assert.equal(titleCase(""), "");
  assert.equal(titleCase("a"), "A");
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-800)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
