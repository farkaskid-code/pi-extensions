import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const lines = readFileSync("answer.txt", "utf8").trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const got1 = (lines[0] ?? "").replace(/^\.\//, "");
  const got2 = (lines[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean).sort().join(",");
  const exp1 = "src/engine.ts:269";
  const exp2 = "auditId,checksum,payload,version";
  pass = got1 === exp1 && got2 === exp2;
  detail = pass ? "exact match" : `got line1=${JSON.stringify(got1)} line2=${JSON.stringify(got2)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
