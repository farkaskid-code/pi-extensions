import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { parseJson } from "./src/json.js";

test("values", () => {
  assert.deepEqual(parseJson('{"a":[1,{"b":null}],"c":true}'), { a: [1, { b: null }], c: true });
  assert.equal(parseJson("-12.34e2"), -1234);
  assert.equal(parseJson("0"), 0);
});
test("strings and escapes", () => {
  assert.equal(parseJson('"a\\\\nb"'), "a\\nb");
  assert.equal(parseJson('"\\\\u0041"'), "A");
  assert.equal(parseJson('"\\\\uD83D\\\\uDE00"'), "\\u{1F600}");
  assert.equal(parseJson('"\\\\\\\\"'), "\\\\");
});
test("error positions", () => {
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
  ];
  for (const [text, pos] of cases) {
    assert.throws(() => parseJson(text), (e) => e instanceof SyntaxError && e.position === pos, text);
  }
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1000)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
