import test from "node:test";
import assert from "node:assert/strict";
import { parseJson5 } from "../src/json5.js";

test("basic values", () => {
  assert.deepEqual(parseJson5('{a: 1, b: [true, null]}'), { a: 1, b: [true, null] });
  assert.equal(parseJson5("'hi'"), "hi");
});

test("comments and trailing commas", () => {
  assert.deepEqual(parseJson5("{\n  // comment\n  a: 1,\n  /* block */\n  b: 2,\n}"), { a: 1, b: 2 });
});
