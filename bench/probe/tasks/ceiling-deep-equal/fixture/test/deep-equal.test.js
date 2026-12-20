import test from "node:test";
import assert from "node:assert/strict";
import { deepEqual } from "../src/deep-equal.js";

test("primitives", () => {
  assert.equal(deepEqual(1, 1), true);
  assert.equal(deepEqual("a", "b"), false);
});

test("objects and arrays", () => {
  assert.equal(deepEqual({ a: 1 }, { a: 1 }), true);
  assert.equal(deepEqual([1, 2], [1, 2]), true);
});
