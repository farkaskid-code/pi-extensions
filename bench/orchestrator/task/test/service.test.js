import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";

test("service add/list/get/update/delete/search", () => {
  const service = createService(createStore());
  const note = service.addNote({ title: "Buy milk", body: "2%" }, { id: "n1" });
  assert.equal(note.id, "n1");
  assert.equal(service.listNotes().length, 1);
  assert.equal(service.getNote("n1").title, "Buy milk");
  const updated = service.updateNote("n1", { body: "Oat milk" });
  assert.equal(updated.body, "Oat milk");
  assert.equal(service.searchNotes("oat").length, 1);
  service.deleteNote("n1");
  assert.equal(service.listNotes().length, 0);
  assert.throws(() => service.getNote("n1"), /not found/);
});
