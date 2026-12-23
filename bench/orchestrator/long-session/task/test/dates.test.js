import test from "node:test";
import assert from "node:assert/strict";
import { parseDuration, addDuration } from "../src/dates.js";

test("parseDuration handles hours and addDuration shifts dates", () => {
  assert.equal(parseDuration("1h"), 3_600_000);
  const now = new Date("2024-01-01T00:00:00.000Z");
  assert.equal(addDuration(now, "1h").toISOString(), "2024-01-01T01:00:00.000Z");
});
