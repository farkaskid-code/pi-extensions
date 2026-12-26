import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseJson5 } from "./src/json5.js";

test("objects, arrays, comments, trailing commas", () => {
  assert.deepEqual(parseJson5("{\\n  // line\\n  a: 1,\\n  /* block */\\n  b: [1, 2,],\\n}"), { a: 1, b: [1, 2] });
  assert.deepEqual(parseJson5("{a:1,a:2}"), { a: 2 });
  assert.deepEqual(parseJson5("{$a_1: true, _b: false}"), { $a_1: true, _b: false });
});

test("strings and escapes", () => {
  assert.equal(parseJson5("'a\\\\nb'"), "a\\nb");
  assert.equal(parseJson5('"a\\\\x41b"'), "aAb");
  assert.equal(parseJson5('"\\\\u0041"'), "A");
  assert.equal(parseJson5("'it\\\\'s'"), "it's");
  assert.equal(parseJson5('"a\\\\\\nb"'), "ab");
  assert.equal(parseJson5("'\\\\v\\\\0'"), "\\v\\0");
});

test("numbers", () => {
  assert.equal(parseJson5("+12"), 12);
  assert.equal(parseJson5(".5"), 0.5);
  assert.equal(parseJson5("5."), 5);
  assert.equal(parseJson5("0x1f"), 31);
  assert.equal(parseJson5("-0x10"), -16);
  assert.equal(parseJson5("Infinity"), Infinity);
  assert.equal(parseJson5("-Infinity"), -Infinity);
  assert.ok(Number.isNaN(parseJson5("NaN")));
  assert.equal(parseJson5("1e3"), 1000);
});

test("errors", () => {
  for (const bad of ["{", "[1,,2]", "{a:}", "'unterminated", "0x", "/* unterminated", "{a 1}"]) {
    assert.throws(() => parseJson5(bad), SyntaxError, bad);
  }
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
