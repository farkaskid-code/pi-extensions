import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "./src/eval.js";

test("precedence and parens", () => {
  assert.equal(evaluate("2+3*4"), 14);
  assert.equal(evaluate("(2+3)*4"), 20);
});
test("left associativity", () => {
  assert.equal(evaluate("8/4/2"), 1);
  assert.equal(evaluate("10-3-2"), 5);
});
test("unary minus", () => {
  assert.equal(evaluate("-3+5"), 2);
  assert.equal(evaluate("-(2+3)"), -5);
  assert.equal(evaluate("2*-3"), -6);
});
test("decimals and whitespace", () => {
  assert.equal(evaluate("1.5*2"), 3);
  assert.equal(evaluate(" 1 + 2 * 3 "), 7);
});
test("variables", () => {
  assert.equal(evaluate("x*y+1", { x: 2, y: 3 }), 7);
});
test("errors", () => {
  for (const [expr, vars] of [["z+1", {}], ["1/0", {}], ["1+", {}], ["(", {}], ["1 2", {}], ["", {}]]) {
    assert.throws(() => evaluate(expr, vars), Error, expr);
  }
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-800)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
