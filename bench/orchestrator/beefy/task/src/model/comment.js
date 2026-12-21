import { requireObject, requireString } from "./validation.js";

export function validateCommentInput(input) {
  requireObject(input, "comment input");
  const author = requireString(input.author, "author");
  const body = requireString(input.body, "body");
  return { author, body };
}

export function createComment(input, options = {}) {
  const validated = validateCommentInput(input);
  const now = options.now ?? new Date().toISOString();
  const id = options.id ?? `comment_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return { id, issueId: options.issueId, ...validated, createdAt: now };
}
