export function validateNoteInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Note input must be an object");
  }
  if (typeof input.title !== "string") {
    throw new TypeError("title must be a string");
  }
  const title = input.title.trim();
  if (!title) {
    throw new Error("title must not be empty");
  }
  if (input.body !== undefined && typeof input.body !== "string") {
    throw new TypeError("body must be a string");
  }
  const body = input.body === undefined ? "" : input.body;
  return { title, body };
}

export function createNote(input, options = {}) {
  const { title, body } = validateNoteInput(input);
  const now = options.now ?? new Date().toISOString();
  const id = options.id ?? `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return { id, title, body, createdAt: now, updatedAt: now };
}

export function updateNote(note, patch, options = {}) {
  if (!note || typeof note !== "object" || Array.isArray(note)) {
    throw new TypeError("note must be an object");
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new TypeError("patch must be an object");
  }
  const merged = {
    title: patch.title ?? note.title,
    body: patch.body ?? note.body,
  };
  const validated = validateNoteInput(merged);
  const now = options.now ?? new Date().toISOString();
  return { ...note, ...validated, updatedAt: now };
}
