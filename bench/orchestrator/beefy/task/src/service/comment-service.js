import { createComment } from "../model/comment.js";

export function createCommentService(store, issueService) {
  function add(issueId, input, options = {}) {
    issueService.getIssue(issueId);
    const comment = createComment(input, { ...options, issueId });
    store.putComment(comment);
    return comment;
  }

  function list(issueId) {
    issueService.getIssue(issueId);
    return store.listComments(issueId);
  }

  return { add, list };
}
