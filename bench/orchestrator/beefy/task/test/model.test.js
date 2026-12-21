import test from "node:test";
import assert from "node:assert/strict";
import { validateIssueInput, createIssue, updateIssue } from "../src/model/issue.js";
import { normalizePriority } from "../src/model/priority.js";
import { normalizeStatus } from "../src/model/status.js";
import { createComment } from "../src/model/comment.js";

test("issue validation and creation", () => {
  assert.deepEqual(validateIssueInput({ title: "  Fix  " }), {
    title: "Fix",
    description: "",
    priority: "medium",
    status: "open",
  });
  assert.throws(() => validateIssueInput({ title: " " }), /empty/);
  assert.throws(() => validateIssueInput({ title: "x", priority: "urgent" }), /priority/);
  const issue = createIssue({ title: "Fix", priority: "high" }, { id: "i1", now: "2024-01-01T00:00:00.000Z" });
  assert.equal(issue.id, "i1");
  assert.equal(issue.priority, "high");
  assert.equal(issue.status, "open");
  const updated = updateIssue(issue, { status: "closed" }, { now: "2024-01-02T00:00:00.000Z" });
  assert.equal(updated.status, "closed");
  assert.equal(updated.createdAt, issue.createdAt);
});

test("priority/status normalization and comments", () => {
  assert.equal(normalizePriority(" HIGH "), "high");
  assert.equal(normalizeStatus(" CLOSED "), "closed");
  const comment = createComment({ author: "alice", body: "hi" }, { id: "c1", issueId: "i1" });
  assert.equal(comment.issueId, "i1");
  assert.equal(comment.author, "alice");
});
