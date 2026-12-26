import test from "node:test";
import assert from "node:assert/strict";
import { match } from "../src/regex.js";

test("basic literals and dot", () => {
  assert.equal(match("abc", "xxabcxx"), true);
  assert.equal(match("abc", "ab"), false);
  assert.equal(match("a.c", "abc"), true);
  assert.equal(match("a.c", "a\nc"), false);
});

test("quantifiers and classes", () => {
  assert.equal(match("ab*c", "abbbc"), true);
  assert.equal(match("[a-c]+", "xxbxx"), true);
  assert.equal(match("^a+$", "aaa"), true);
});
