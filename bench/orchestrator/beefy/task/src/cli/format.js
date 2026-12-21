export function formatIssueLine(issue) {
  return `- ${issue.id} | ${issue.title} | ${issue.status} | ${issue.priority}`;
}

export function formatIssue(issue) {
  return [
    `id: ${issue.id}`,
    `title: ${issue.title}`,
    `description: ${issue.description}`,
    `status: ${issue.status}`,
    `priority: ${issue.priority}`,
  ].join("\n");
}

export function formatComment(comment) {
  return `${comment.id} | ${comment.author} | ${comment.body}`;
}
