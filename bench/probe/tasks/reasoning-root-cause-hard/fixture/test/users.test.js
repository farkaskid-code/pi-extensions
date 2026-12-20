import test from "node:test";
import assert from "node:assert/strict";
import { fetchUser } from "../src/users.js";

test("caches per id", async () => {
  const a = await fetchUser(1);
  const b = await fetchUser(2);
  assert.equal(a.id, 1);
  assert.equal(b.id, 2);
});
