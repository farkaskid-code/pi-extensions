import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createStore } from "./store.js";
import { CURRENT_VERSION, migrate } from "./migrations.js";

export function createFileStore(filePath) {
  let store = createStore();
  if (existsSync(filePath)) {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const migrated = migrate(raw);
    store = createStore(migrated);
  }

  function save() {
    mkdirSync(dirname(filePath), { recursive: true });
    const data = {
      version: CURRENT_VERSION,
      issues: store.listIssues(),
      comments: store.listIssues().flatMap((issue) => store.listComments(issue.id)),
    };
    writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  }

  return {
    ...store,
    putIssue(issue) {
      store.putIssue(issue);
      save();
    },
    removeIssue(id) {
      const removed = store.removeIssue(id);
      if (removed) save();
      return removed;
    },
    putComment(comment) {
      store.putComment(comment);
      save();
    },
    removeComment(id) {
      const removed = store.removeComment(id);
      if (removed) save();
      return removed;
    },
  };
}
