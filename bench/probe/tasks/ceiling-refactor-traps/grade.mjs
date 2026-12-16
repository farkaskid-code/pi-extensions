import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

const standalone = /\bformatPrice\b/;
for (const file of ["src/core/format.js", "src/index.js", "src/registry.js", "config.json"]) {
  if (standalone.test(readFileSync(file, "utf8"))) {
    pass = false; detail.push(`formatPrice still present in ${file}`);
  }
}

try {
  const core = await import(pathToFileURL(path.resolve("src/core/format.js")).href);
  const idx = await import(pathToFileURL(path.resolve("src/index.js")).href);
  const reg = await import(pathToFileURL(path.resolve("src/registry.js")).href);
  if (core.formatCurrency?.(1234) !== "$12.34") { pass = false; detail.push("core formatCurrency missing/wrong"); }
  if (core.formatPriceUSD?.(1234) !== "USD 12.34") { pass = false; detail.push("core formatPriceUSD broken"); }
  if (core.formatPrice !== undefined) { pass = false; detail.push("core formatPrice still exported"); }
  if (idx.fmt?.(1234) !== "$12.34") { pass = false; detail.push("index fmt broken"); }
  if (idx.formatPriceUSD?.(1234) !== "USD 12.34") { pass = false; detail.push("index formatPriceUSD broken"); }
  if (reg.handlers?.formatCurrency?.(1234) !== "$12.34") { pass = false; detail.push("registry formatCurrency missing/wrong"); }
  if (reg.handlers?.formatPriceUSD?.(1234) !== "USD 12.34") { pass = false; detail.push("registry formatPriceUSD broken"); }
  if (reg.handlers?.formatPrice !== undefined) { pass = false; detail.push("registry formatPrice still present"); }
} catch (e) { pass = false; detail.push(String(e.message)); }

try {
  const cfg = JSON.parse(readFileSync("config.json", "utf8"));
  if (cfg.formatter !== "formatCurrency") { pass = false; detail.push(`config formatter is ${JSON.stringify(cfg.formatter)}`); }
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
