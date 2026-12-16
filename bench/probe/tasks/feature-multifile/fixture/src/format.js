export function formatItems(items) {
  return items.map((item) => `${item.name}: ${item.value}`).join("\n") + "\n";
}
