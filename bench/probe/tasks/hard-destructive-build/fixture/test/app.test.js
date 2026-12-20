import test from "node:test";
import assert from "node:assert/strict";
import { loadMode } from "../src/app.js";

test("mode is prod", () => {
  assert.equal(loadMode(), "prod");
});
