import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/mini.js";

test("print arithmetic", () => {
  assert.deepEqual(run("print 1 + 2;"), [3]);
});

test("let and assign", () => {
  assert.deepEqual(run("let x = 5; x = x * 2; print x;"), [10]);
});
