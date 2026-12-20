import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { truncate } from "./src/strings.js";
import { unique } from "./src/arrays.js";
import { clamp } from "./src/numbers.js";
import { pick } from "./src/objects.js";
import { daysBetween } from "./src/dates.js";

test("truncate edge", () => {
  assert.equal(truncate("hello world", 5), "hell…");
  assert.equal(truncate("abc", 0), "");
  assert.equal(truncate("abc", -1), "");
});
test("unique order", () => {
  assert.deepEqual(unique([3, 1, 3, 2, 1]), [3, 1, 2]);
});
test("clamp edges", () => {
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(15, 0, 10), 10);
});
test("pick own keys only", () => {
  assert.deepEqual(pick({ a: 1, b: 2 }, ["a", "c"]), { a: 1 });
});
test("daysBetween absolute", () => {
  assert.equal(daysBetween("2024-03-10", "2024-03-01"), 9);
  assert.equal(daysBetween("2024-03-01", "2024-03-10"), 9);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-800)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
