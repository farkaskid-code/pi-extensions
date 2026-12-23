import test from "node:test";
import assert from "node:assert/strict";
import { createEventBus } from "../src/events.js";

test("event bus delivers events to listeners", () => {
  const bus = createEventBus();
  const seen = [];
  bus.on("created", (payload) => seen.push(payload.id));
  bus.emit("created", { id: "b1" });
  assert.deepEqual(seen, ["b1"]);
  assert.equal(bus.listenerCount("created"), 1);
});
