import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  const v = Number(raw);
  pass = Number.isFinite(v) && Math.abs(v - 0.7063) < 1e-4;
  detail = pass ? "exact match" : `got ${JSON.stringify(raw)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
