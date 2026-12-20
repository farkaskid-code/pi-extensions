import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tsc = "node_modules/.bin/tsc";
const check = spawnSync(tsc, ["--noEmit"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (check.status !== 0) { pass = false; detail.push(`tsc --noEmit failed: ${(check.stdout + check.stderr).slice(-400)}`); }

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

const html = readFileSync("src/renderers/html.ts", "utf8");
if (!/renderHtml\s*\(/.test(html)) { pass = false; detail.push("HtmlRenderer.renderHtml missing"); }
if (/\brender\s*\(/.test(html)) { pass = false; detail.push("HtmlRenderer.render still present"); }

for (const file of ["src/renderers/json.ts", "src/renderers/markdown.ts", "src/renderers/text.ts", "src/renderers/xml.ts"]) {
  const src = readFileSync(file, "utf8");
  if (!/\brender\s*\(/.test(src)) { pass = false; detail.push(`${file} render method changed`); }
}

const checks = [
  ["src/pages/about.ts", /primary\.renderHtml\s*\(/, /primary\.render\s*\(/],
  ["src/pages/blog.ts", /ctx\.renderer\.renderHtml\s*\(/, /ctx\.renderer\.render\s*\(/],
  ["src/pages/docs.ts", /getPrimaryRenderer\(\)\.renderHtml\s*\(/, /getPrimaryRenderer\(\)\.render\s*\(/],
  ["src/pages/home.ts", /h\.renderHtml\s*\(/, /h\.render\s*\(/],
  ["src/views/view37.ts", /ctx\.renderer\.renderHtml\s*\(/, /ctx\.renderer\.render\s*\(/],
];
for (const [file, want, bad] of checks) {
  const src = readFileSync(file, "utf8");
  if (!want.test(src)) { pass = false; detail.push(`${file} missing renderHtml call`); }
  if (bad.test(src)) { pass = false; detail.push(`${file} still calls render`); }
}

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
