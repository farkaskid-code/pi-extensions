import test from "node:test";
import assert from "node:assert/strict";
import { mergeBookmarks } from "../src/sync.js";

test("mergeBookmarks combines disjoint bookmark lists", () => {
  const local = [{ id: "a", title: "A", url: "https://a", tags: [], status: "active" }];
  const remote = [{ id: "b", title: "B", url: "https://b", tags: [], status: "active" }];
  const merged = mergeBookmarks(local, remote);
  assert.deepEqual(merged.map((bookmark) => bookmark.id).sort(), ["a", "b"]);
});
