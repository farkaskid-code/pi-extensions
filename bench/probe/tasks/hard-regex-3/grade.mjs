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

test("basics, quantifiers, classes", () => {
  assert.equal(match("abc", "xxabcxx"), true);
  assert.equal(match("a.c", "a\\nc"), false);
  assert.equal(match("^abc$", "abc"), true);
  assert.equal(match("a{2,3}?b", "aaab"), true);
  assert.equal(match("[a-c]+", "xxbxx"), true);
  assert.equal(match("\\\\d+", "abc123"), true);
  assert.equal(match("\\\\s+", "a b"), true);
});

test("capturing groups and backreferences", () => {
  assert.equal(match("(a)\\\\1", "aa"), true);
  assert.equal(match("(a)\\\\1", "ab"), false);
  assert.equal(match("^(a|b)\\\\1$", "aa"), true);
  assert.equal(match("^(a|b)\\\\1$", "ab"), false);
  assert.equal(match("(a)(b)\\\\2\\\\1", "abba"), true);
  assert.equal(match("(a)(b)\\\\2\\\\1", "abab"), false);
  assert.equal(match("(ab)+\\\\1", "ababab"), true);
  assert.equal(match("(a)(b(c))\\\\3\\\\2\\\\1", "abccbca"), true);
  assert.equal(match("(a)(b(c))\\\\3\\\\2\\\\1", "abccba"), false);
});

test("non-capturing groups and lookahead", () => {
  assert.equal(match("(?:ab)+", "abab"), true);
  assert.equal(match("a(?=b)", "ab"), true);
  assert.equal(match("a(?=b)", "ac"), false);
  assert.equal(match("a(?!b)", "ac"), true);
  assert.equal(match("a(?!b)", "ab"), false);
  assert.equal(match("^(?=.*a)(?=.*b).*$", "ba"), true);
  assert.equal(match("^(?=.*a)(?=.*b).*$", "aa"), false);
  assert.equal(match("^(?!ab).*$", "ac"), true);
  assert.equal(match("^(?!ab).*$", "ab"), false);
});

test("escapes and empty", () => {
  assert.equal(match("a\\\\.c", "a.c"), true);
  assert.equal(match("a\\\\.c", "abc"), false);
  assert.equal(match("", "abc"), true);
  assert.equal(match("^$", ""), true);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
