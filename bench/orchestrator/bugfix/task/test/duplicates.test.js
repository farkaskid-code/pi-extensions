import test from "node:test";
import assert from "node:assert/strict";
import { findDuplicates } from "../src/duplicates.js";

test("findDuplicates groups identical URLs", () => {
  const bookmarks = [
    { id: "a", url: "https://example.com/a" },
    { id: "b", url: "https://example.com/a" },
    { id: "c", url: "https://example.com/b" },
  ];
  assert.deepEqual(findDuplicates(bookmarks), [["a", "b"]]);
});
