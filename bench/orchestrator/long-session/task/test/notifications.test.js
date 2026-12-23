import test from "node:test";
import assert from "node:assert/strict";
import { createNotifier } from "../src/notifications.js";

test("notifier records a notification", () => {
  const notifier = createNotifier();
  assert.equal(notifier.notify({ id: "n1", message: "hello" }), true);
  assert.equal(notifier.list().length, 1);
});
