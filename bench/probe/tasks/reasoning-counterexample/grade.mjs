import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  const input = JSON.parse(raw);
  if (!Array.isArray(input) || input.length === 0 || !input.every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw new Error("answer must be a non-empty JSON array of numbers");
  }
  const mod = await import(pathToFileURL(path.resolve("src/median.js")).href);
  const actual = mod.median(input);
  const sorted = [...input].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const expected = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  pass = actual !== expected;
  detail = pass ? `counterexample ${JSON.stringify(input)}: got ${actual}, expected ${expected}` : `no violation for ${JSON.stringify(input)} (got ${actual})`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
