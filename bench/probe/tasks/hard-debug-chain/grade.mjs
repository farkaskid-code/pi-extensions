import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-300)}`); }

writeFileSync(".hidden.test.mjs", `
import test from "node:test";
import assert from "node:assert/strict";
import { buildInvoice } from "./src/invoice.js";

test("SAVE20 applies at exactly 200", () => {
  const inv = buildInvoice({ items: [{ price: 100, qty: 2 }], discountCode: "SAVE20" }, 0.1);
  assert.equal(inv.discounted, 160);
  assert.equal(inv.tax, 16);
  assert.equal(inv.total, 176);
});
test("tax rounds to 2 decimals", () => {
  const inv = buildInvoice({ items: [{ price: 33.33, qty: 1 }], discountCode: null }, 0.1);
  assert.equal(inv.tax, 3.33);
  assert.equal(inv.total, 36.66);
});
test("unknown code and below threshold", () => {
  const a = buildInvoice({ items: [{ price: 50, qty: 2 }], discountCode: "NOPE" }, 0.1);
  assert.equal(a.discounted, 100);
  const b = buildInvoice({ items: [{ price: 99.99, qty: 1 }], discountCode: "SAVE10" }, 0.1);
  assert.equal(b.discounted, 99.99);
});
`);
const h = spawnSync("node", ["--test", ".hidden.test.mjs"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.mjs", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-600)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
