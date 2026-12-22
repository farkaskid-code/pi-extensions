export function formatTags(tags) {
  return Array.isArray(tags) && tags.length > 0 ? tags.join(", ") : "-";
}

export function formatBookmark(bookmark) {
  return [
    `id: ${bookmark.id}`,
    `title: ${bookmark.title}`,
    `url: ${bookmark.url}`,
    `status: ${bookmark.status}`,
  ].join("\n");
}
