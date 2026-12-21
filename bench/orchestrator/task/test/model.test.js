import test from "node:test";
import assert from "node:assert/strict";
import { validateNoteInput, createNote, updateNote } from "../src/model.js";

test("validateNoteInput trims title and defaults body", () => {
  assert.deepEqual(validateNoteInput({ title: "  Hello  " }), {
    title: "Hello",
    body: "",
  });
});

test("validateNoteInput rejects invalid input", () => {
  assert.throws(() => validateNoteInput(null), TypeError);
  assert.throws(() => validateNoteInput({ title: 123 }), TypeError);
  assert.throws(() => validateNoteInput({ title: "   " }), /empty/);
  assert.throws(() => validateNoteInput({ title: "x", body: 5 }), TypeError);
});

test("createNote and updateNote preserve identity and timestamps", () => {
  const note = createNote(
    { title: "First", body: "Body" },
    { id: "n1", now: "2024-01-01T00:00:00.000Z" },
  );
  assert.deepEqual(note, {
    id: "n1",
    title: "First",
    body: "Body",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  });
  const updated = updateNote(
    note,
    { title: "Second" },
    { now: "2024-01-02T00:00:00.000Z" },
  );
  assert.equal(updated.id, "n1");
  assert.equal(updated.title, "Second");
  assert.equal(updated.body, "Body");
  assert.equal(updated.createdAt, note.createdAt);
  assert.equal(updated.updatedAt, "2024-01-02T00:00:00.000Z");
});
