import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { match } from "./src/regex.js";

test("literals, dot, anchors", () => {
  assert.equal(match("abc", "xxabcxx"), true);
  assert.equal(match("abc", "ab"), false);
  assert.equal(match("a.c", "abc"), true);
  assert.equal(match("a.c", "a\\nc"), false);
  assert.equal(match("^abc", "abcd"), true);
  assert.equal(match("^abc", "xabc"), false);
  assert.equal(match("abc$", "xabc"), true);
  assert.equal(match("abc$", "abcx"), false);
});

test("quantifiers and non-greedy", () => {
  assert.equal(match("ab*c", "ac"), true);
  assert.equal(match("ab*c", "abbbc"), true);
  assert.equal(match("ab+c", "ac"), false);
  assert.equal(match("ab?c", "ac"), true);
  assert.equal(match("ab?c", "abc"), true);
  assert.equal(match("a{3}", "aa"), false);
  assert.equal(match("a{3}", "aaa"), true);
  assert.equal(match("a{2,4}", "aaaaa"), true);
  assert.equal(match("a{2,}", "aaaa"), true);
  assert.equal(match("a{2,3}?b", "aaab"), true);
  assert.equal(match("a.*?b", "axbxb"), true);
  assert.equal(match("^a.*?b$", "axbxb"), true);
});

test("classes and shorthands", () => {
  assert.equal(match("[a-c]+", "xxbxx"), true);
  assert.equal(match("[^a-c]", "d"), true);
  assert.equal(match("[^a-c]", "b"), false);
  assert.equal(match("[\\\\]\\\\-]+", "]--"), true);
  assert.equal(match("\\\\d+", "abc123"), true);
  assert.equal(match("\\\\d+", "abc"), false);
  assert.equal(match("\\\\w+", "a_1"), true);
  assert.equal(match("\\\\s+", "a b"), true);
  assert.equal(match("\\\\D+", "abc"), true);
  assert.equal(match("\\\\D+", "123"), false);
  assert.equal(match("[\\\\d]+", "x42"), true);
});

test("groups and alternation", () => {
  assert.equal(match("(ab|cd)+", "abcd"), true);
  assert.equal(match("^(ab|cd)$", "ab"), true);
  assert.equal(match("^(ab|cd)$", "abcd"), false);
  assert.equal(match("^(a|ab)c$", "abc"), true);
  assert.equal(match("^(a|ab)c$", "ac"), true);
});

test("escapes and empty", () => {
  assert.equal(match("a\\\\.c", "a.c"), true);
  assert.equal(match("a\\\\.c", "abc"), false);
  assert.equal(match("", "abc"), true);
  assert.equal(match("^$", ""), true);
  assert.equal(match("^$", "a"), false);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
