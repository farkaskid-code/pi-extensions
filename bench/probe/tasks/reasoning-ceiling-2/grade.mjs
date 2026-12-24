import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  pass = raw === "328515267";
  detail = pass ? "exact match" : `got ${JSON.stringify(raw)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
