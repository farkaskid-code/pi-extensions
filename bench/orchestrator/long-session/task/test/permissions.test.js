import test from "node:test";
import assert from "node:assert/strict";
import { can } from "../src/permissions.js";

test("viewer can read and editor can write", () => {
  assert.equal(can("viewer", "read"), true);
  assert.equal(can("editor", "write"), true);
});
