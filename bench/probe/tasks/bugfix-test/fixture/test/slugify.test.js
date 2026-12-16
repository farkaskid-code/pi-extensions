import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slugify.js";

test("lowercases and joins words", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});

test("trims surrounding punctuation and whitespace", () => {
  assert.equal(slugify("  Hello,   World!  "), "hello-world");
});

test("collapses runs of separators", () => {
  assert.equal(slugify("A--B__C"), "a-b-c");
});
