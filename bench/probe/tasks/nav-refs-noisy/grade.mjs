import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  const lines = raw.split(/\r?\n/).map((s) => s.trim().replace(/^\.\//, "")).filter(Boolean);
  const expected = [
    "src/pages/about.ts:6",
    "src/pages/blog.ts:6",
    "src/pages/docs.ts:7",
    "src/pages/home.ts:7",
    "src/views/view37.ts:7",
  ];
  const got = [...new Set(lines)].sort();
  pass = got.length === expected.length && expected.every((e) => got.includes(e));
  detail = pass ? "exact match" : `got ${JSON.stringify(got)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
