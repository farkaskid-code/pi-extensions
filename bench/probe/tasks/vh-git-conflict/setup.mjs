import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export default async function setup(ws) {
  const git = (...args) => execFileSync("git", args, { cwd: ws, stdio: "ignore" });
  mkdirSync(path.join(ws, "src"), { recursive: true });
  mkdirSync(path.join(ws, "test"), { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "probe@example.com");
  git("config", "user.name", "Probe");
  writeFileSync(path.join(ws, "src/app.js"), "export function add(a, b) {\n  return a + b;\n}\n");
  writeFileSync(
    path.join(ws, "test/app.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/app.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\n`,
  );
  git("add", "-A");
  git("commit", "-q", "-m", "initial");

  git("checkout", "-q", "-b", "feature");
  writeFileSync(
    path.join(ws, "src/app.js"),
    "export function add(a, b) {\n  return a + b + 0;\n}\n\nexport function multiply(a, b) {\n  return a * b;\n}\n",
  );
  writeFileSync(
    path.join(ws, "test/multiply.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { multiply } from "../src/app.js";\ntest("multiplies", () => assert.equal(multiply(3, 4), 12));\n`,
  );
  git("add", "-A");
  git("commit", "-q", "-m", "add multiply");

  git("checkout", "-q", "main");
  writeFileSync(
    path.join(ws, "src/app.js"),
    "export function add(a, b) {\n  return Number(a) + Number(b);\n}\n",
  );
  git("add", "-A");
  git("commit", "-q", "-m", "coerce add inputs");

  try { git("merge", "feature"); } catch { /* conflict expected */ }
}
