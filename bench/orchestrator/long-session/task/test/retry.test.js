import test from "node:test";
import assert from "node:assert/strict";
import { withRetry } from "../src/retry.js";

test("withRetry returns the first successful result", async () => {
  const result = await withRetry(async () => "ok");
  assert.equal(result, "ok");
});
