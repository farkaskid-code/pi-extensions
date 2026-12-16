import test from "node:test";
import assert from "node:assert/strict";
import { parseQuery } from "../src/alpha.js";
import { chunk } from "../src/beta.js";
import { formatBytes } from "../src/gamma.js";
import { titleCase } from "../src/delta.js";

test("alpha basic", () => {
  assert.deepEqual(parseQuery("a=1&b=2"), { a: "1", b: "2" });
});
test("beta basic", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
test("gamma basic", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
});
test("delta basic", () => {
  assert.equal(titleCase("hello world"), "Hello World");
});
