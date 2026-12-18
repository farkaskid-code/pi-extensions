import test from "node:test";
import assert from "node:assert/strict";
import { parseJsonString } from "../src/json-string.js";

test("parses a simple string", () => {
  assert.equal(parseJsonString('"hello"'), "hello");
});

test("parses escapes", () => {
  assert.equal(parseJsonString('"a\\nb"'), "a\nb");
});
