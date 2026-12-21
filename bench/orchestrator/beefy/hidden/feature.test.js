import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store/store.js";
import { createFileStore } from "../src/store/file-store.js";
import { createIssueService } from "../src/service/issue-service.js";
import { createCommentService } from "../src/service/comment-service.js";
import { createSearchService } from "../src/service/search-service.js";

const CLI = new URL("../bin/issues.js", import.meta.url).pathname;
function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("workflow transitions enforce allowed state graph", () => {
  const issues = createIssueService(createStore());
  const issue = issues.create({ title: "Workflow" }, { id: "i1" });
  assert.equal(issue.status, "open");
  issues.transition("i1", "in_progress", { actor: "alice" });
  assert.equal(issues.getIssue("i1").status, "in_progress");
  issues.transition("i1", "blocked", { actor: "alice" });
  assert.equal(issues.getIssue("i1").status, "blocked");
  issues.transition("i1", "closed", { actor: "alice" });
  assert.equal(issues.getIssue("i1").status, "closed");
  assert.throws(() => issues.transition("i1", "in_progress"), /transition/i);
  issues.transition("i1", "open", { actor: "alice" });
  assert.equal(issues.getIssue("i1").status, "open");
  assert.throws(() => issues.transition("i1", "bogus"), /status|state/i);
});

test("assignment and labels normalize and validate", () => {
  const issues = createIssueService(createStore());
  issues.create({ title: "Meta" }, { id: "i1" });
  assert.equal(issues.getIssue("i1").assignee, null);
  assert.deepEqual(issues.getIssue("i1").labels, []);
  issues.assign("i1", "  Alice  ", { actor: "bob" });
  assert.equal(issues.getIssue("i1").assignee, "Alice");
  issues.unassign("i1", { actor: "bob" });
  assert.equal(issues.getIssue("i1").assignee, null);
  assert.throws(() => issues.assign("i1", 42), TypeError);
  issues.addLabel("i1", " Work ", { actor: "bob" });
  issues.addLabel("i1", "work", { actor: "bob" });
  issues.addLabel("i1", "URGENT", { actor: "bob" });
  assert.deepEqual(issues.getIssue("i1").labels, ["work", "urgent"]);
  issues.removeLabel("i1", "WORK", { actor: "bob" });
  assert.deepEqual(issues.getIssue("i1").labels, ["urgent"]);
  assert.throws(() => issues.addLabel("i1", 5), TypeError);
});

test("audit history records mutations with actor and details", () => {
  const issues = createIssueService(createStore());
  issues.create({ title: "Audit" }, { id: "i1", actor: "alice" });
  issues.update("i1", { description: "changed" }, { actor: "alice" });
  issues.transition("i1", "in_progress", { actor: "bob" });
  issues.assign("i1", "carol", { actor: "bob" });
  issues.addLabel("i1", "backend", { actor: "bob" });
  const history = issues.getHistory("i1");
  assert.ok(history.length >= 5);
  assert.equal(history[0].issueId, "i1");
  assert.ok(history.every((entry) => typeof entry.id === "string" && typeof entry.at === "string"));
  assert.ok(history.some((entry) => entry.action === "created" && entry.actor === "alice"));
  assert.ok(history.some((entry) => entry.action === "transitioned" && entry.actor === "bob"));
  assert.ok(history.some((entry) => entry.action === "assigned" && entry.actor === "bob"));
  assert.ok(history.some((entry) => entry.action === "label_added" && entry.actor === "bob"));
});

test("v1 store migrates defaults and saves version 2 with audit", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-hidden-"));
  const file = join(dir, "issues.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      issues: [
        { id: "old", title: "Old", description: "Body", priority: "high", status: "open", createdAt: "x", updatedAt: "x" },
        { id: "done", title: "Done", description: "", priority: "low", status: "closed", createdAt: "x", updatedAt: "x" },
      ],
      comments: [],
    }),
    "utf8",
  );
  const store = createFileStore(file);
  assert.equal(store.getIssue("old").assignee, null);
  assert.deepEqual(store.getIssue("old").labels, []);
  assert.equal(store.getIssue("done").status, "closed");
  const issues = createIssueService(store);
  issues.addLabel("old", "legacy", { actor: "migration" });
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 2);
  assert.deepEqual(raw.issues.find((i) => i.id === "old").labels, ["legacy"]);
  assert.ok(Array.isArray(raw.audit));
  assert.ok(raw.audit.some((entry) => entry.issueId === "old" && entry.action === "label_added"));
});

test("filters combine status, assignee, label, and query with AND", () => {
  const issues = createIssueService(createStore());
  issues.create({ title: "Alpha bug", description: "login", priority: "high" }, { id: "a" });
  issues.create({ title: "Beta bug", description: "signup", priority: "low" }, { id: "b" });
  issues.create({ title: "Gamma docs", description: "readme", priority: "medium" }, { id: "c" });
  issues.assign("a", "alice");
  issues.assign("b", "alice");
  issues.addLabel("a", "backend");
  issues.addLabel("b", "frontend");
  issues.transition("a", "in_progress");
  assert.deepEqual(issues.list({ status: "in_progress" }).map((i) => i.id), ["a"]);
  assert.deepEqual(issues.list({ assignee: "alice" }).map((i) => i.id).sort(), ["a", "b"]);
  assert.deepEqual(issues.list({ label: "backend" }).map((i) => i.id), ["a"]);
  assert.deepEqual(issues.list({ assignee: "alice", label: "frontend" }).map((i) => i.id), ["b"]);
  assert.deepEqual(issues.list({ query: "backend" }).map((i) => i.id), ["a"]);
  assert.deepEqual(issues.list({ query: "alice" }).map((i) => i.id).sort(), ["a", "b"]);
  assert.deepEqual(issues.list({ status: "in_progress", query: "login" }).map((i) => i.id), ["a"]);
});

test("CLI supports workflow, assignment, labels, filters, and history", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-hidden-cli-"));
  const data = join(dir, "issues.json");
  let res = run(["--data", data, "create", "--title", "Alpha", "--description", "login bug", "--priority", "high"]);
  assert.equal(res.status, 0, res.stderr);
  const id = res.stdout.match(/Created (\S+):/)[1];
  res = run(["--data", data, "transition", id, "in_progress", "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "assign", id, "bob", "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "label", "add", id, "Backend", "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "label", "add", id, "backend", "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "show", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /status: in_progress/);
  assert.match(res.stdout, /assignee: bob/);
  assert.match(res.stdout, /labels: backend/);
  res = run(["--data", data, "list", "--status", "in_progress", "--assignee", "bob", "--label", "backend", "--query", "login"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Alpha/);
  res = run(["--data", data, "history", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /transitioned/);
  assert.match(res.stdout, /alice/);
  res = run(["--data", data, "unassign", id, "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "label", "remove", id, "backend", "--actor", "alice"]);
  assert.equal(res.status, 0, res.stderr);
  res = run(["--data", data, "show", id]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /assignee: -/);
  assert.match(res.stdout, /labels: -/);
});

test("CLI loads v1 data and exposes defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "issues-hidden-cli-"));
  const data = join(dir, "issues.json");
  writeFileSync(
    data,
    JSON.stringify({
      version: 1,
      issues: [{ id: "old", title: "Old", description: "Body", priority: "medium", status: "open", createdAt: "x", updatedAt: "x" }],
      comments: [],
    }),
    "utf8",
  );
  let res = run(["--data", data, "show", "old"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /assignee: -/);
  assert.match(res.stdout, /labels: -/);
  res = run(["--data", data, "history", "old"]);
  assert.equal(res.status, 0, res.stderr);
});
