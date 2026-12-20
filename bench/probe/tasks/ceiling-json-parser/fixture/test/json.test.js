import test from "node:test";
import assert from "node:assert/strict";
import { parseJson } from "../src/json.js";

test("object", () => {
  assert.deepEqual(parseJson('{"a":1}'), { a: 1 });
});

test("array", () => {
  assert.deepEqual(parseJson("[1,2,3]"), [1, 2, 3]);
});
