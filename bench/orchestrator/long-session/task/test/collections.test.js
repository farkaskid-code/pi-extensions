import test from "node:test";
import assert from "node:assert/strict";
import { createCollectionStore } from "../src/collections.js";

test("collections create, list, and resolve paths", () => {
  const collections = createCollectionStore();
  collections.create({ id: "a", name: "Root" });
  collections.create({ id: "b", name: "Child", parentId: "a" });
  assert.equal(collections.list().length, 2);
  assert.deepEqual(collections.path("b").map((c) => c.id), ["a", "b"]);
});
