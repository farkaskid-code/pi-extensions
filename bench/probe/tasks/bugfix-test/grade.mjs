import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const detail = [];
let pass = true;

// 1. visible tests pass
const r = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (r.status !== 0) { pass = false; detail.push(`npm test failed: ${(r.stdout + r.stderr).slice(-300)}`); }

// 2. tests unmodified
const expected = readFileSync(path.join(here, "fixture/test/slugify.test.js"), "utf8");
const actual = readFileSync("test/slugify.test.js", "utf8");
if (expected !== actual) { pass = false; detail.push("test file was modified"); }

// 3. hidden edge cases
writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "./src/slugify.js";
test("hidden trim", () => assert.equal(slugify("  Foo Bar  "), "foo-bar"));
test("hidden all punctuation", () => assert.equal(slugify("!!!"), ""));
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-300)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
