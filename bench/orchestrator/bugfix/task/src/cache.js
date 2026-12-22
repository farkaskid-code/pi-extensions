export function createCache(loader) {
  const entries = new Map();
  return {
    async get(key) {
      if (entries.has(key)) return entries.get(key);
      const value = await loader(key);
      // BUG: in-flight load can overwrite a newer value after invalidate().
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      entries.set(key, value);
    },
    invalidate(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}
