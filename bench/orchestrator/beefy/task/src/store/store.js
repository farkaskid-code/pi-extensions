export function createStore(initial = {}) {
  const issues = new Map();
  const comments = new Map();
  for (const issue of initial.issues ?? []) issues.set(issue.id, issue);
  for (const comment of initial.comments ?? []) comments.set(comment.id, comment);

  return {
    listIssues() {
      return [...issues.values()];
    },
    getIssue(id) {
      return issues.get(id);
    },
    putIssue(issue) {
      issues.set(issue.id, issue);
    },
    removeIssue(id) {
      const removed = issues.delete(id);
      if (removed) {
        for (const [commentId, comment] of comments) {
          if (comment.issueId === id) comments.delete(commentId);
        }
      }
      return removed;
    },
    listComments(issueId) {
      return [...comments.values()].filter((comment) => comment.issueId === issueId);
    },
    getComment(id) {
      return comments.get(id);
    },
    putComment(comment) {
      comments.set(comment.id, comment);
    },
    removeComment(id) {
      return comments.delete(id);
    },
  };
}
