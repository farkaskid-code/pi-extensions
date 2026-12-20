import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  const lines = raw.split(/\r?\n/).map((s) => s.trim().replace(/^\.\//, "")).filter(Boolean);
  const expected = [
    "src/pages.py:8",
    "src/pages.py:14",
    "src/pages.py:19",
    "src/views.py:90",
  ];
  const got = [...new Set(lines)].sort();
  pass = got.length === expected.length && expected.every((e) => got.includes(e));
  detail = pass ? "exact match" : `got ${JSON.stringify(got)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
