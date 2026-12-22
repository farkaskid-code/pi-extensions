import test from "node:test";
import assert from "node:assert/strict";
import { validateBookmarkInput, createBookmark, updateBookmark } from "../src/model.js";

test("validateBookmarkInput trims title/url and defaults tags", () => {
  assert.deepEqual(validateBookmarkInput({ title: "  Example  ", url: " https://example.com " }), {
    title: "Example",
    url: "https://example.com",
    tags: [],
  });
});

test("validateBookmarkInput rejects invalid input", () => {
  assert.throws(() => validateBookmarkInput(null), TypeError);
  assert.throws(() => validateBookmarkInput({ title: 123, url: "https://x" }), TypeError);
  assert.throws(() => validateBookmarkInput({ title: "   ", url: "https://x" }), /empty/);
  assert.throws(() => validateBookmarkInput({ title: "x", url: 5 }), TypeError);
});

test("createBookmark and updateBookmark preserve identity and timestamps", () => {
  const bookmark = createBookmark(
    { title: "First", url: "https://first.example" },
    { id: "b1", now: "2024-01-01T00:00:00.000Z" },
  );
  assert.deepEqual(bookmark, {
    id: "b1",
    title: "First",
    url: "https://first.example",
    tags: [],
    status: "active",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  });
  const updated = updateBookmark(
    bookmark,
    { title: "Second" },
    { now: "2024-01-02T00:00:00.000Z" },
  );
  assert.equal(updated.id, "b1");
  assert.equal(updated.title, "Second");
  assert.equal(updated.url, "https://first.example");
  assert.equal(updated.createdAt, bookmark.createdAt);
  assert.equal(updated.updatedAt, "2024-01-02T00:00:00.000Z");
});
