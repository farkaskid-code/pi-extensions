import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function createStore(initialNotes = []) {
  const notes = new Map();
  for (const note of initialNotes) notes.set(note.id, note);

  return {
    list() {
      return [...notes.values()];
    },
    get(id) {
      return notes.get(id);
    },
    put(note) {
      notes.set(note.id, note);
    },
    remove(id) {
      return notes.delete(id);
    },
    save(filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(
        filePath,
        `${JSON.stringify({ version: 1, notes: [...notes.values()] }, null, 2)}\n`,
        "utf8",
      );
    },
    load(filePath) {
      const raw = JSON.parse(readFileSync(filePath, "utf8"));
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.notes)) {
        throw new Error("Invalid store file");
      }
      notes.clear();
      for (const note of raw.notes) {
        if (note && typeof note === "object" && typeof note.id === "string") {
          notes.set(note.id, note);
        }
      }
    },
  };
}

export function createFileStore(filePath) {
  const store = createStore();
  if (existsSync(filePath)) store.load(filePath);
  return {
    ...store,
    put(note) {
      store.put(note);
      store.save(filePath);
    },
    remove(id) {
      const removed = store.remove(id);
      if (removed) store.save(filePath);
      return removed;
    },
  };
}
