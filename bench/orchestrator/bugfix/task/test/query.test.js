import test from "node:test";
import assert from "node:assert/strict";
import { filterBookmarks } from "../src/query.js";

const bookmarks = [
  { id: "a", title: "Alpha", url: "https://alpha.example", tags: ["work"], status: "active" },
  { id: "b", title: "Beta", url: "https://beta.example", tags: ["home"], status: "archived" },
];

test("filters by status", () => {
  assert.deepEqual(filterBookmarks(bookmarks, { status: "active" }).map((b) => b.id), ["a"]);
});

test("filters by exact tag", () => {
  assert.deepEqual(filterBookmarks(bookmarks, { tag: "work" }).map((b) => b.id), ["a"]);
});

test("filters by title/url query", () => {
  assert.deepEqual(filterBookmarks(bookmarks, { query: "beta" }).map((b) => b.id), ["b"]);
  assert.deepEqual(filterBookmarks(bookmarks, { query: "alpha.example" }).map((b) => b.id), ["a"]);
});

test("sorts by title ascending", () => {
  assert.deepEqual(filterBookmarks(bookmarks, { sort: "title" }).map((b) => b.id), ["a", "b"]);
});
