import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const raw = readFileSync("answer.txt", "utf8").trim();
  const lines = raw.split(/\r?\n/).map((s) => s.trim().replace(/^\.\//, "")).filter(Boolean);
  const expected = [
    "src/currency.js:2",
    "src/discount.js:4",
    "src/fees.js:2",
    "src/invoice.js:12",
    "src/shipping.js:2",
    "src/tax.js:2",
  ];
  const got = [...new Set(lines)].sort();
  pass = got.length === expected.length && expected.every((e) => got.includes(e));
  detail = pass ? "all root causes found" : `got ${JSON.stringify(got)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
