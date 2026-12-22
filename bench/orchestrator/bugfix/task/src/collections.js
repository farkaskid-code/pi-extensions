export function createCollectionStore() {
  const collections = new Map();

  function get(id) {
    return collections.get(id);
  }

  function list() {
    return [...collections.values()];
  }

  function create({ id, name, parentId = null }) {
    if (typeof id !== "string" || !id.trim()) throw new TypeError("id must be a non-empty string");
    if (typeof name !== "string" || !name.trim()) throw new Error("name must not be empty");
    if (parentId !== null && !collections.has(parentId)) {
      throw new Error(`Parent collection not found: ${parentId}`);
    }
    const collection = { id: id.trim(), name: name.trim(), parentId };
    collections.set(collection.id, collection);
    return collection;
  }

  function move(id, parentId) {
    const collection = collections.get(id);
    if (!collection) throw new Error(`Collection not found: ${id}`);
    if (parentId !== null && !collections.has(parentId)) {
      throw new Error(`Parent collection not found: ${parentId}`);
    }
    collection.parentId = parentId;
    return collection;
  }

  function remove(id) {
    const collection = collections.get(id);
    if (!collection) throw new Error(`Collection not found: ${id}`);
    collections.delete(id);
    return collection;
  }

  function path(id) {
    const out = [];
    let current = collections.get(id);
    while (current) {
      out.unshift(current);
      current = current.parentId ? collections.get(current.parentId) : undefined;
    }
    return out;
  }

  return { create, get, list, move, remove, path };
}
