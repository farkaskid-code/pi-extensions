export function filterIssues(issues, filters = {}) {
  let result = [...issues];
  if (filters.status !== undefined && filters.status !== null && String(filters.status).trim()) {
    const status = String(filters.status).trim().toLowerCase();
    result = result.filter((issue) => issue.status === status);
  }
  if (filters.priority !== undefined && filters.priority !== null && String(filters.priority).trim()) {
    const priority = String(filters.priority).trim().toLowerCase();
    result = result.filter((issue) => issue.priority === priority);
  }
  if (filters.query !== undefined && filters.query !== null && String(filters.query).trim()) {
    const q = String(filters.query).trim().toLowerCase();
    result = result.filter(
      (issue) =>
        issue.title.toLowerCase().includes(q) ||
        issue.description.toLowerCase().includes(q),
    );
  }
  return result;
}
