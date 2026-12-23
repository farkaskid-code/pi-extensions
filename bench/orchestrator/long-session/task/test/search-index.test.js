import test from "node:test";
import assert from "node:assert/strict";
import { createSearchIndex } from "../src/search-index.js";

test("search index finds bookmarks by title and url", () => {
  const index = createSearchIndex();
  index.rebuild([
    { id: "a", title: "Alpha", url: "https://alpha.example", tags: ["work"] },
    { id: "b", title: "Beta", url: "https://beta.example", tags: ["home"] },
  ]);
  assert.deepEqual(index.search("alpha"), ["a"]);
  assert.deepEqual(index.search("beta.example"), ["b"]);
});
