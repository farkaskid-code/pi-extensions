import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";

test("service add/get/list/update/delete", () => {
  const service = createService(createStore());
  const bookmark = service.addBookmark(
    { title: "Example", url: "https://example.com" },
    { id: "b1" },
  );
  assert.equal(bookmark.id, "b1");
  assert.equal(service.list().length, 1);
  assert.equal(service.getBookmark("b1").title, "Example");
  const updated = service.updateBookmark("b1", { title: "Updated" });
  assert.equal(updated.title, "Updated");
  service.deleteBookmark("b1");
  assert.equal(service.list().length, 0);
  assert.throws(() => service.getBookmark("b1"), /not found/);
});

test("service transitions active bookmark to archived", () => {
  const service = createService(createStore());
  service.addBookmark({ title: "Example", url: "https://example.com" }, { id: "b1" });
  const updated = service.transition("b1", "archived");
  assert.equal(updated.status, "archived");
});
