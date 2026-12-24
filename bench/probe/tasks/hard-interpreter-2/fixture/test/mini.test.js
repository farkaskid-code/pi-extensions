import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/mini.js";

test("basic arithmetic and print", () => {
  assert.deepEqual(run("print 1 + 2 * 3;"), [7]);
  assert.deepEqual(run("let x = 5; x = x + 1; print x;"), [6]);
});

test("if and while", () => {
  assert.deepEqual(run("let x = 1; if (x < 2) { print 1; } else { print 0; }"), [1]);
  assert.deepEqual(run("let i = 0; while (i < 3) { print i; i = i + 1; }"), [0, 1, 2]);
});
