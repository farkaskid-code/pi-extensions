export function createQueue() {
  const items = [];
  return {
    enqueue(task) {
      items.push(task);
      return this;
    },
    async drain() {
      while (items.length > 0) {
        const task = items.pop();
        await task();
      }
    },
    size() {
      return items.length;
    },
  };
}
