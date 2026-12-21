import { createNote, updateNote } from "./model.js";

export function createService(store) {
  function getNote(id) {
    const note = store.get(id);
    if (!note) throw new Error(`Note not found: ${id}`);
    return note;
  }

  function listNotes({ query } = {}) {
    let notes = store.list();
    if (query !== undefined && query !== null && String(query).trim()) {
      const q = String(query).toLowerCase();
      notes = notes.filter(
        (note) =>
          note.title.toLowerCase().includes(q) || note.body.toLowerCase().includes(q),
      );
    }
    return notes;
  }

  function addNote(input, options) {
    const note = createNote(input, options);
    store.put(note);
    return note;
  }

  function updateNoteById(id, patch, options) {
    const note = getNote(id);
    const updated = updateNote(note, patch, options);
    store.put(updated);
    return updated;
  }

  function deleteNote(id) {
    if (!store.remove(id)) throw new Error(`Note not found: ${id}`);
  }

  function searchNotes(query) {
    return listNotes({ query });
  }

  return {
    addNote,
    listNotes,
    getNote,
    updateNote: updateNoteById,
    deleteNote,
    searchNotes,
  };
}
