import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

const text = spawnSync("node", ["src/cli.js", "data/sample.json"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (text.status !== 0 || text.stdout !== "alpha: 1\nbeta: 2\n") {
  pass = false; detail.push(`text output changed: ${JSON.stringify(text.stdout)}`);
}

const json = spawnSync("node", ["src/cli.js", "--json", "data/sample.json"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (json.status !== 0) {
  pass = false; detail.push(`--json failed: ${(json.stdout + json.stderr).slice(-300)}`);
} else {
  try {
    const parsed = JSON.parse(json.stdout);
    const ok = Array.isArray(parsed) && parsed.length === 2 && parsed[0].name === "alpha" && parsed[1].value === 2;
    if (!ok) { pass = false; detail.push(`unexpected json: ${json.stdout.slice(0, 200)}`); }
  } catch (e) { pass = false; detail.push(`invalid json: ${json.stdout.slice(0, 200)}`); }
}

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
