import test from "node:test";
import assert from "node:assert/strict";
import { multiply } from "../src/math.js";
import { enabled } from "../src/feature.js";

test("multiplies", () => {
  assert.equal(multiply(3, 4), 12);
});

test("feature is enabled", () => {
  assert.equal(enabled, true);
});
