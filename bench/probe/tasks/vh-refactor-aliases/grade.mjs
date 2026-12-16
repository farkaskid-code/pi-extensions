import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

const grep = spawnSync("grep", ["-rn", "formatMoney", "src"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (grep.status === 0) { pass = false; detail.push(`formatMoney still present: ${grep.stdout.slice(0, 200)}`); }

try {
  const core = await import(pathToFileURL(path.resolve("src/core/money.js")).href);
  const idx = await import(pathToFileURL(path.resolve("src/index.js")).href);
  if (core.formatCurrency?.(1234) !== "$12.34") { pass = false; detail.push("core formatCurrency missing/wrong"); }
  if (idx.formatCurrency?.(1234) !== "$12.34" && idx.fmt?.(1234) !== "$12.34") {
    pass = false; detail.push("index re-export missing/wrong");
  }
} catch (e) { pass = false; detail.push(String(e.message)); }

try {
  const dir = path.resolve("src/features");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    const fn = Object.values(mod)[0];
    if (typeof fn !== "function" || fn(1234) !== "$12.34") {
      pass = false; detail.push(`feature ${f} broken`); break;
    }
  }
} catch (e) { pass = false; detail.push(String(e.message)); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
