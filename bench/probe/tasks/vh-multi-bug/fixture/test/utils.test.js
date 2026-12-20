import test from "node:test";
import assert from "node:assert/strict";
import { truncate } from "../src/strings.js";
import { clamp } from "../src/numbers.js";

test("truncate short", () => {
  assert.equal(truncate("hello", 10), "hello");
});

test("truncate long", () => {
  assert.equal(truncate("hello world", 5), "hell…");
});

test("clamp", () => {
  assert.equal(clamp(5, 1, 3), 3);
});
