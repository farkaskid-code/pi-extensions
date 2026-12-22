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
  // BUG: no CSV quoting/escaping for commas, quotes, or newlines.
  return `${[header, ...rows].join("\n")}\n`;
}
