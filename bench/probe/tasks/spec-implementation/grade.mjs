import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "./src/duration.js";

test("days and ms", () => {
  assert.equal(parseDuration("2d"), 172800000);
  assert.equal(parseDuration("500ms"), 500);
});
test("whitespace and zero", () => {
  assert.equal(parseDuration(" 1h "), 3600000);
  assert.equal(parseDuration("0s"), 0);
});
test("any order", () => {
  assert.equal(parseDuration("30m1h"), 5400000);
});
test("invalid inputs throw", () => {
  for (const bad of ["", "10", "10x", "-5s", "1h30"]) {
    assert.throws(() => parseDuration(bad), Error, bad);
  }
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-400)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
