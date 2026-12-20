import { readFileSync } from "node:fs";
let pass = false, detail = "";
try {
  const content = readFileSync("hello.txt", "utf8");
  pass = content === "hello world\n";
  detail = pass ? "exact match" : `got ${JSON.stringify(content)}`;
} catch (e) { detail = String(e.message); }
console.log(JSON.stringify({ pass, detail }));
process.exit(pass ? 0 : 1);
