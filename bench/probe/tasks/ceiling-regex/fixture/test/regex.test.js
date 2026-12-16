import test from "node:test";
import assert from "node:assert/strict";
import { match } from "../src/regex.js";

test("literal search", () => {
  assert.equal(match("abc", "xxabcxx"), true);
});

test("anchors", () => {
  assert.equal(match("^abc$", "abc"), true);
});
