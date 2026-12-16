import test from "node:test";
import assert from "node:assert/strict";
import { diffLines } from "../src/diff.js";

test("identical", () => {
  assert.deepEqual(diffLines(["a"], ["a"]), [{ type: "equal", value: "a" }]);
});

test("replace", () => {
  assert.deepEqual(diffLines(["a"], ["b"]), [
    { type: "insert", value: "b" },
    { type: "delete", value: "a" },
  ]);
});
