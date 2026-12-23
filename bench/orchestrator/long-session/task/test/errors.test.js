import test from "node:test";
import assert from "node:assert/strict";
import { createError, ERROR_CODES } from "../src/errors.js";

test("createError returns an Error with the message", () => {
  const error = createError(ERROR_CODES.INVALID_URL, "bad url");
  assert.ok(error instanceof Error);
  assert.equal(error.message, "bad url");
});
