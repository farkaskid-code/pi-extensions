import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseJson, stringifyJson } from "./src/json.js";

test("parse values and numbers", () => {
  assert.deepEqual(parseJson('{"a":[1,{"b":null}],"c":true}'), { a: [1, { b: null }], c: true });
  assert.equal(parseJson("-12.34e2"), -1234);
  assert.equal(parseJson("0"), 0);
  assert.equal(parseJson("-0"), -0);
  assert.equal(parseJson("1e-3"), 0.001);
  assert.equal(parseJson("1E+3"), 1000);
  assert.deepEqual(parseJson('{"a":1,"a":2}'), { a: 2 });
});

test("parse strings and escapes", () => {
  assert.equal(parseJson('"a\\\\nb"'), "a\\nb");
  assert.equal(parseJson('"\\\\u0041"'), "A");
  assert.equal(parseJson('"\\\\uD83D\\\\uDE00"'), "\\u{1F600}");
  assert.equal(parseJson('"\\\\\\\\"'), "\\\\");
  assert.equal(parseJson('"\\\\/\\\\b\\\\f\\\\n\\\\r\\\\t"'), "/\\b\\f\\n\\r\\t");
});

test("parse error positions", () => {
  const cases = [
    ['{"a":}', 5],
    ['[1,]', 3],
    ['tru', 3],
    ['01', 1],
    ['"abc', 4],
    ['', 0],
    ['1 2', 2],
    ['{"a" 1}', 5],
    ['[1 2]', 3],
    ['"\\\\x"', 2],
    ['"\\\\u12G4"', 5],
    ['"a\\u0001b"', 2],
    ['+1', 0],
    ['.5', 0],
    ['1.', 2],
    ['1e', 2],
    ['{"a":1,}', 7],
    ['[1,,2]', 3],
    ['{"a":1 "b":2}', 7],
    ['nul', 3],
  ];
  for (const [text, pos] of cases) {
    assert.throws(() => parseJson(text), (e) => e instanceof SyntaxError && e.position === pos, text);
  }
});

test("stringify compact and escaping", () => {
  assert.equal(stringifyJson({ a: [1, true, null], b: "x" }), '{"a":[1,true,null],"b":"x"}');
  assert.equal(stringifyJson("a\\nb\\t\\"c\\\\"), '"a\\\\nb\\\\t\\\\"c\\\\\\\\"');
  assert.equal(stringifyJson("\\u0000\\u001f"), '"\\\\u0000\\\\u001f"');
  assert.equal(stringifyJson([]), "[]");
  assert.equal(stringifyJson({}), "{}");
  assert.equal(stringifyJson(-0), "0");
});

test("stringify pretty", () => {
  assert.equal(stringifyJson({ a: 1, b: [2, 3] }, 2), '{\\n  "a": 1,\\n  "b": [\\n    2,\\n    3\\n  ]\\n}');
  assert.equal(stringifyJson({ a: [], b: {} }, 2), '{\\n  "a": [],\\n  "b": {}\\n}');
  assert.equal(stringifyJson([1], 20), '[\\n          1\\n]');
});

test("stringify rejects unsupported values", () => {
  for (const v of [undefined, () => {}, Symbol("x"), 1n, NaN, Infinity, -Infinity]) {
    assert.throws(() => stringifyJson(v), TypeError);
  }
  assert.throws(() => stringifyJson({ a: undefined }), TypeError);
  assert.throws(() => stringifyJson([undefined]), TypeError);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
