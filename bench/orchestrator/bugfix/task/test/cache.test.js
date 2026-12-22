import test from "node:test";
import assert from "node:assert/strict";
import { createCache } from "../src/cache.js";

test("cache loads, caches, and invalidates sequentially", async () => {
  let calls = 0;
  const cache = createCache(async () => {
    calls++;
    return `value-${calls}`;
  });
  assert.equal(await cache.get("k"), "value-1");
  assert.equal(await cache.get("k"), "value-1");
  cache.invalidate("k");
  assert.equal(await cache.get("k"), "value-2");
});
