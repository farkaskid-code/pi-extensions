import test from "node:test";
import assert from "node:assert/strict";
import { match } from "../src/regex.js";

test("basic literals and quantifiers", () => {
  assert.equal(match("abc", "xxabcxx"), true);
  assert.equal(match("ab*c", "abbbc"), true);
  assert.equal(match("a{2,3}", "aaa"), true);
});

test("groups and alternation", () => {
  assert.equal(match("(ab|cd)+", "abcd"), true);
  assert.equal(match("^(ab|cd)$", "ab"), true);
});
