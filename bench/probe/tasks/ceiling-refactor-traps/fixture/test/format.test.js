import test from "node:test";
import assert from "node:assert/strict";
import { fmt } from "../src/index.js";

test("formats", () => {
  assert.equal(fmt(1234), "$12.34");
});
