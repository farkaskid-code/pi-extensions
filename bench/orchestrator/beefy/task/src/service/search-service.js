export function createSearchService(issueService) {
  return {
    search(query) {
      return issueService.search(query);
    },
  };
}
