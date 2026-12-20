import test from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../src/eval.js";

test("adds", () => {
  assert.equal(evaluate("1+2"), 3);
});

test("precedence", () => {
  assert.equal(evaluate("2*3+4"), 10);
});
