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

test("precedence, unary, modulo, logical", () => {
  assert.deepEqual(run("print 2 + 3 * 4; print (2 + 3) * 4; print 7 % 3;"), [14, 20, 1]);
  assert.deepEqual(run("print -2 * 3; print !0; print !5;"), [-6, 1, 0]);
  assert.deepEqual(run("print 1 < 2; print 2 <= 2; print 3 == 3; print 3 != 4;"), [1, 1, 1, 1]);
  assert.deepEqual(run("print 0 && 1; print 1 && 2; print 0 || 3; print 1 || 3;"), [0, 1, 1, 1]);
  assert.deepEqual(run("print 0 && nope(); print 1 || nope();"), [0, 1]);
});

test("strings and concatenation", () => {
  assert.deepEqual(run('print "a" + "b"; print "x" + 1; print 1 + "x";'), ["ab", "x1", "1x"]);
  assert.deepEqual(run('print "a\\\\nb";'), ["a\\nb"]);
  assert.deepEqual(run('print "a" == "a"; print "a" != "b";'), [1, 1]);
});

test("for, break, continue", () => {
  assert.deepEqual(run("for (let i = 0; i < 5; i = i + 1) { if (i == 2) { continue; } if (i == 4) { break; } print i; }"), [0, 1, 3]);
  assert.deepEqual(run("let s = 0; for (let i = 1; i <= 4; i = i + 1) { s = s + i; } print s;"), [10]);
});

test("functions, recursion, scoping", () => {
  assert.deepEqual(run("fn add(a, b) { return a + b; }; print add(2, 3);"), [5]);
  assert.deepEqual(run("fn fact(n) { if (n <= 1) { return 1; } return n * fact(n - 1); }; print fact(5);"), [120]);
  assert.deepEqual(run("let x = 10; fn f(a) { let x = a; return x; }; print f(3); print x;"), [3, 10]);
  assert.deepEqual(run("fn f() { return; }; print f();"), [0]);
  assert.deepEqual(run("print g(); fn g() { return 7; }"), [7]);
});

test("comments and separators", () => {
  assert.deepEqual(run("// hi\\nlet x = 1\\nprint x; // there\\nprint x + 1"), [1, 2]);
});

test("errors", () => {
  assert.throws(() => run("print x;"), Error);
  assert.throws(() => run("x = 1;"), Error);
  assert.throws(() => run("print 1 / 0;"), Error);
  assert.throws(() => run("print 1 % 0;"), Error);
  assert.throws(() => run("return 1;"), Error);
  assert.throws(() => run("break;"), Error);
  assert.throws(() => run("continue;"), Error);
  assert.throws(() => run("print nope(1);"), Error);
  assert.throws(() => run("fn f(a) { return a; }; print f();"), Error);
  assert.throws(() => run("fn f(a) { return a; }; print f(1, 2);"), Error);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
