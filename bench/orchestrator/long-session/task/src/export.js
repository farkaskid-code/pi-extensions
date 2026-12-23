export function toCsv(bookmarks) {
  const header = "id,title,url,tags,status";
  const rows = bookmarks.map((bookmark) =>
    [
      bookmark.id,
      bookmark.title,
      bookmark.url,
      (bookmark.tags ?? []).join(";"),
      bookmark.status,
    ].join(","),
  );
  return `${[header, ...rows].join("\n")}\n`;
}
