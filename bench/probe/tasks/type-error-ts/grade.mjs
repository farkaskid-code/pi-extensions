import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
const detail = [];
let pass = true;

const tsc = "node_modules/.bin/tsc";
const check = spawnSync(tsc, ["--noEmit"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (check.status !== 0) { pass = false; detail.push(`tsc --noEmit failed: ${(check.stdout + check.stderr).slice(-300)}`); }

const build = spawnSync(tsc, ["--outDir", ".grade-out"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (build.status !== 0) {
  pass = false; detail.push(`tsc build failed: ${(build.stdout + build.stderr).slice(-300)}`);
} else {
  const run = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { label } from "./.grade-out/index.js"; if (label("  hello world ") !== "HELLO") process.exit(1);`],
    { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
  if (run.status !== 0) { pass = false; detail.push(`behavior changed: ${(run.stdout + run.stderr).slice(-200)}`); }
}
rmSync(".grade-out", { recursive: true, force: true });

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
