import test from "node:test";
import assert from "node:assert/strict";
import { deepEqual } from "./src/deep-equal.js";

test("primitives", () => {
  assert.equal(deepEqual(1, 1), true);
  assert.equal(deepEqual("a", "a"), true);
  assert.equal(deepEqual(1, "1"), false);
  assert.equal(deepEqual(null, null), true);
  assert.equal(deepEqual(null, {}), false);
  assert.equal(deepEqual(undefined, undefined), true);
  assert.equal(deepEqual(NaN, NaN), true);
  assert.equal(deepEqual(0, -0), false);
});

test("arrays", () => {
  assert.equal(deepEqual([1, [2, 3]], [1, [2, 3]]), true);
  assert.equal(deepEqual([1, 2], [1, 2, 3]), false);
  assert.equal(deepEqual([1, 2], [2, 1]), false);
});

test("objects", () => {
  assert.equal(deepEqual({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 2 } }), true);
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(deepEqual({ a: 1 }, { a: 2 }), false);
});

test("Date and RegExp", () => {
  assert.equal(deepEqual(new Date(1000), new Date(1000)), true);
  assert.equal(deepEqual(new Date(1000), new Date(2000)), false);
  assert.equal(deepEqual(new Date(1000), 1000), false);
  assert.equal(deepEqual(/a/g, /a/g), true);
  assert.equal(deepEqual(/a/g, /a/i), false);
  assert.equal(deepEqual(/a/g, "a"), false);
});

test("Map and Set", () => {
  assert.equal(deepEqual(new Map([["a", 1], ["b", 2]]), new Map([["b", 2], ["a", 1]])), true);
  assert.equal(deepEqual(new Map([["a", 1]]), new Map([["a", 2]])), false);
  assert.equal(deepEqual(new Map([["a", 1]]), new Map([["b", 1]])), false);
  assert.equal(deepEqual(new Set([1, 2, 3]), new Set([3, 2, 1])), true);
  assert.equal(deepEqual(new Set([1, 2]), new Set([1, 2, 3])), false);
});

test("cycles", () => {
  const a = {}; a.self = a;
  const b = {}; b.self = b;
  assert.equal(deepEqual(a, b), true);
  const c = {}; c.self = c;
  const d = {}; d.self = {};
  assert.equal(deepEqual(c, d), false);
});

test("mixed", () => {
  assert.equal(deepEqual([1, { a: 2 }], [1, { a: 2 }]), true);
  assert.equal(deepEqual({ a: [1] }, { a: [1] }), true);
});

test("Map with object keys and Set with object elements", () => {
  assert.equal(deepEqual(new Map([[{ a: 1 }, 1]]), new Map([[{ a: 1 }, 1]])), true);
  assert.equal(deepEqual(new Map([[{ a: 1 }, 1]]), new Map([[{ a: 2 }, 1]])), false);
  assert.equal(deepEqual(new Set([{ a: 1 }]), new Set([{ a: 1 }])), true);
  assert.equal(deepEqual(new Set([{ a: 1 }]), new Set([{ a: 2 }])), false);
});

test("nested cycles, functions, symbols, nested -0/NaN", () => {
  const a = { x: {} }; a.x.parent = a;
  const b = { x: {} }; b.x.parent = b;
  assert.equal(deepEqual(a, b), true);
  const f = () => 1;
  assert.equal(deepEqual(f, f), true);
  assert.equal(deepEqual(() => 1, () => 1), false);
  const s = Symbol("a");
  assert.equal(deepEqual(s, s), true);
  assert.equal(deepEqual(Symbol("a"), Symbol("a")), false);
  assert.equal(deepEqual({ a: 0 }, { a: -0 }), false);
  assert.equal(deepEqual({ a: NaN }, { a: NaN }), true);
});
