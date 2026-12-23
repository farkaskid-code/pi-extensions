import test from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

test("queue drains a single task", async () => {
  const queue = createQueue();
  let ran = false;
  queue.enqueue(async () => {
    ran = true;
  });
  await queue.drain();
  assert.equal(ran, true);
  assert.equal(queue.size(), 0);
});
