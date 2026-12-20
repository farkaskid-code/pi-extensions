import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const detail = [];
let pass = true;

const src = readFileSync("src/deep-equal.js", "utf8");
if (/isDeepStrictEqual|deepStrictEqual|node:util|node:assert|from\s+["']util["']|from\s+["']assert["']|require\(["'](util|assert)["']\)/.test(src)) {
  pass = false;
  detail.push("must implement deepEqual without util/assert deep equality helpers");
}

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

copyFileSync(path.join(here, "hidden.test.mjs"), ".hidden.test.mjs");
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-800)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
