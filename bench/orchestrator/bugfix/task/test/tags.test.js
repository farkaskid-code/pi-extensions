import test from "node:test";
import assert from "node:assert/strict";
import { listTags, renameTagInBookmarks } from "../src/tags.js";

test("listTags counts tags and renameTagInBookmarks renames exact tags", () => {
  const bookmarks = [
    { id: "a", tags: ["work", "home"] },
    { id: "b", tags: ["work"] },
  ];
  assert.deepEqual(listTags(bookmarks), [
    { tag: "home", count: 1 },
    { tag: "work", count: 2 },
  ]);
  const renamed = renameTagInBookmarks(bookmarks, "work", "office");
  assert.deepEqual(renamed[0].tags, ["office", "home"]);
  assert.deepEqual(renamed[1].tags, ["office"]);
});
