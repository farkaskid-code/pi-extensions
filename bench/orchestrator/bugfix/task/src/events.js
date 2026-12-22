export function createEventBus() {
  const listeners = new Map();
  return {
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      // BUG: does not return an unsubscribe function.
    },
    emit(event, payload) {
      const list = listeners.get(event) ?? [];
      for (const handler of [...list]) handler(payload);
    },
    listenerCount(event) {
      return (listeners.get(event) ?? []).length;
    },
  };
}
