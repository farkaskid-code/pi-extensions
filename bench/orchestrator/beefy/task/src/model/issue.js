import { normalizePriority } from "./priority.js";
import { normalizeStatus } from "./status.js";
import { requireObject, requireString } from "./validation.js";

export function validateIssueInput(input) {
  requireObject(input, "issue input");
  const title = requireString(input.title, "title");
  const description =
    input.description === undefined ? "" : requireString(input.description, "description", { allowEmpty: true });
  const priority = normalizePriority(input.priority);
  const status = normalizeStatus(input.status);
  return { title, description, priority, status };
}

export function createIssue(input, options = {}) {
  const validated = validateIssueInput(input);
  const now = options.now ?? new Date().toISOString();
  const id = options.id ?? `issue_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return { id, ...validated, createdAt: now, updatedAt: now };
}

export function updateIssue(issue, patch, options = {}) {
  requireObject(issue, "issue");
  requireObject(patch, "patch");
  const merged = {
    title: patch.title ?? issue.title,
    description: patch.description ?? issue.description,
    priority: patch.priority ?? issue.priority,
    status: patch.status ?? issue.status,
  };
  const validated = validateIssueInput(merged);
  const now = options.now ?? new Date().toISOString();
  return { ...issue, ...validated, updatedAt: now };
}
