import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store/store.js";
import { createIssueService } from "../src/service/issue-service.js";
import { createCommentService } from "../src/service/comment-service.js";
import { createSearchService } from "../src/service/search-service.js";

test("issue service CRUD, filters, and comments", () => {
  const store = createStore();
  const issues = createIssueService(store);
  const comments = createCommentService(store, issues);
  const search = createSearchService(issues);
  const issue = issues.create({ title: "Fix login", description: "auth", priority: "high" }, { id: "i1" });
  assert.equal(issue.id, "i1");
  assert.equal(issues.list({ priority: "high" }).length, 1);
  assert.equal(issues.list({ status: "closed" }).length, 0);
  assert.equal(search.search("auth").length, 1);
  const comment = comments.add("i1", { author: "alice", body: "looks good" }, { id: "c1" });
  assert.equal(comment.id, "c1");
  assert.equal(comments.list("i1").length, 1);
  issues.close("i1");
  assert.equal(issues.getIssue("i1").status, "closed");
  issues.reopen("i1");
  assert.equal(issues.getIssue("i1").status, "open");
  issues.remove("i1");
  assert.equal(issues.list().length, 0);
});
