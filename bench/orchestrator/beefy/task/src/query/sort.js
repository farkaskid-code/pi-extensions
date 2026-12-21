export function sortIssues(issues, sortBy = "updated") {
  const copy = [...issues];
  if (sortBy === "created") {
    copy.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  } else {
    copy.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  return copy;
}
