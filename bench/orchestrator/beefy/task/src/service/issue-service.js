import { createIssue, updateIssue } from "../model/issue.js";
import { filterIssues } from "../query/filters.js";
import { sortIssues } from "../query/sort.js";

export function createIssueService(store) {
  function getIssue(id) {
    const issue = store.getIssue(id);
    if (!issue) throw new Error(`Issue not found: ${id}`);
    return issue;
  }

  function create(input, options) {
    const issue = createIssue(input, options);
    store.putIssue(issue);
    return issue;
  }

  function list(filters = {}) {
    return sortIssues(filterIssues(store.listIssues(), filters), filters.sort);
  }

  function update(id, patch, options) {
    const issue = getIssue(id);
    const updated = updateIssue(issue, patch, options);
    store.putIssue(updated);
    return updated;
  }

  function close(id, options) {
    return update(id, { status: "closed" }, options);
  }

  function reopen(id, options) {
    return update(id, { status: "open" }, options);
  }

  function remove(id) {
    if (!store.removeIssue(id)) throw new Error(`Issue not found: ${id}`);
  }

  function search(query) {
    return list({ query });
  }

  return { create, list, getIssue, update, close, reopen, remove, search };
}
