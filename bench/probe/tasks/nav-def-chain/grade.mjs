import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim().replace(/^\.\//, "");
  pass = raw === "src/modules/mod53.ts:7";
  detail = pass ? "exact match" : `got ${JSON.stringify(raw)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
