import test from "node:test";
import assert from "node:assert/strict";
import { parseJsonString } from "./src/json-string.js";

test("valid strings", () => {
  assert.equal(parseJsonString('"hello"'), "hello");
  assert.equal(parseJsonString('""'), "");
  assert.equal(parseJsonString('"a\\nb"'), "a\nb");
  assert.equal(parseJsonString('"\\u0041"'), "A");
  assert.equal(parseJsonString('"\\uD83D\\uDE00"'), "😀");
  assert.equal(parseJsonString('"\\""'), '"');
  assert.equal(parseJsonString('"\\\\"'), "\\");
});

test("error positions", () => {
  const cases = [
    ['"abc', 4],
    ['"a\\q"', 3],
    ['"a\\u12G4"', 6],
    ['"a\\u12"', 6],
    ['"a\nb"', 2],
    ['"a"x', 3],
    ['"a', 2],
    ['a', 0],
  ];
  for (const [text, pos] of cases) {
    assert.throws(
      () => parseJsonString(text),
      (e) => e instanceof SyntaxError && e.position === pos,
      JSON.stringify(text),
    );
  }
});
