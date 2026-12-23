export function createNotifier() {
  const items = [];
  const seen = new Set();
  return {
    notify(event) {
      items.push({ ...event, at: event.at ?? new Date().toISOString() });
      return true;
    },
    list() {
      return [...items];
    },
    clear() {
      items.length = 0;
      seen.clear();
    },
  };
}
