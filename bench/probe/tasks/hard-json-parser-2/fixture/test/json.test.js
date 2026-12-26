import test from "node:test";
import assert from "node:assert/strict";
import { parseJson, stringifyJson } from "../src/json.js";

test("parse basic values", () => {
  assert.deepEqual(parseJson('{"a":[1,true,null]}'), { a: [1, true, null] });
  assert.equal(parseJson('"hi"'), "hi");
  assert.equal(parseJson("-12.5e1"), -125);
});

test("stringify basic values", () => {
  assert.equal(stringifyJson({ a: [1, true, null] }), '{"a":[1,true,null]}');
  assert.equal(stringifyJson("hi"), '"hi"');
  assert.equal(stringifyJson({ a: 1 }, 2), '{\n  "a": 1\n}');
});
