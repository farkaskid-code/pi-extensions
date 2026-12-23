import test from "node:test";
import assert from "node:assert/strict";
import { parseReminder, isDue } from "../src/reminders.js";

test("parseReminder handles hours and isDue compares dates", () => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  const at = parseReminder("1h", now);
  assert.equal(at.toISOString(), "2024-01-01T01:00:00.000Z");
  assert.equal(isDue(at, new Date("2024-01-01T02:00:00.000Z")), true);
  assert.equal(isDue(at, now), false);
});
