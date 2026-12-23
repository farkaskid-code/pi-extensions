import test from "node:test";
import assert from "node:assert/strict";
import { createSnapshotStore } from "../src/snapshots.js";

test("snapshot store adds, lists, and restores a snapshot", () => {
  const store = createSnapshotStore();
  const snapshot = store.add("first", { a: 1 });
  assert.equal(store.list().length, 1);
  assert.deepEqual(store.restore(snapshot.id), { a: 1 });
});
