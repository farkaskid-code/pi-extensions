import test from "node:test";
import assert from "node:assert/strict";
import { summarizeBookmarks } from "../src/reports.js";

test("summarizeBookmarks counts statuses and tags", () => {
  const summary = summarizeBookmarks([
    { id: "a", status: "active", tags: ["work"] },
    { id: "b", status: "archived", tags: ["home"] },
  ]);
  assert.equal(summary.total, 2);
  assert.equal(summary.byStatus.active, 1);
  assert.equal(summary.tagCounts.work, 1);
});
