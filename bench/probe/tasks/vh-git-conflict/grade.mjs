import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

const app = readFileSync("src/app.js", "utf8");
if (app.includes("<<<<<<<") || app.includes(">>>>>>>")) {
  pass = false; detail.push("conflict markers remain");
}

try {
  const mod = await import(pathToFileURL(path.resolve("src/app.js")).href);
  if (mod.add?.("2", "3") !== 5) { pass = false; detail.push("add coercion lost"); }
  if (mod.multiply?.(3, 4) !== 12) { pass = false; detail.push("multiply lost"); }
} catch (e) { pass = false; detail.push(String(e.message)); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
