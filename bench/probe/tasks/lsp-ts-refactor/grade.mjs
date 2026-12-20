import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const tsc = "node_modules/.bin/tsc";
const check = spawnSync(tsc, ["--noEmit"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (check.status !== 0) { pass = false; detail.push(`tsc --noEmit failed: ${(check.stdout + check.stderr).slice(-400)}`); }

const tests = spawnSync("npm", ["test"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`npm test failed: ${(tests.stdout + tests.stderr).slice(-400)}`); }

writeFileSync(".hidden.test.ts", `
import test from "node:test";
import assert from "node:assert/strict";
import { addMoney, buildReceipt, orderSubtotal, summarizeByCurrency, type Order } from "./src/index.ts";

test("mixed currencies throw", () => {
  assert.throws(() => addMoney({ cents: 100, currency: "USD" }, { cents: 100, currency: "EUR" }), Error);
  const bad: Order = {
    id: "bad",
    items: [
      { sku: "A", qty: 1, unitPrice: { cents: 100, currency: "USD" } },
      { sku: "B", qty: 1, unitPrice: { cents: 100, currency: "EUR" } },
    ],
    status: { kind: "draft" },
  };
  assert.throws(() => orderSubtotal(bad), Error);
});

test("empty items throws", () => {
  const empty: Order = { id: "empty", items: [], status: { kind: "draft" } };
  assert.throws(() => orderSubtotal(empty), Error);
});

test("multi-currency paid summary & refunded receipt", () => {
  const o1: Order = { id: "1", items: [{ sku: "A", qty: 1, unitPrice: { cents: 500, currency: "USD" } }], status: { kind: "paid", paidAt: "2026-01-01", receiptId: "R1" } };
  const o2: Order = { id: "2", items: [{ sku: "B", qty: 2, unitPrice: { cents: 300, currency: "USD" } }], status: { kind: "paid", paidAt: "2026-01-02", receiptId: "R2" } };
  const o3: Order = { id: "3", items: [{ sku: "C", qty: 1, unitPrice: { cents: 400, currency: "GBP" } }], status: { kind: "paid", paidAt: "2026-01-03", receiptId: "R3" } };
  const o4: Order = { id: "4", items: [{ sku: "D", qty: 1, unitPrice: { cents: 999, currency: "EUR" } }], status: { kind: "refunded", refundedAt: "2026-01-04", reason: "late" } };
  assert.deepEqual(summarizeByCurrency([o1, o2, o3, o4]), {
    USD: { cents: 1100, currency: "USD" },
    GBP: { cents: 400, currency: "GBP" },
  });
  assert.equal(buildReceipt(o4), "4 | REFUNDED (late at 2026-01-04) | €9.99 | guest");
});
`);
const h = spawnSync(process.execPath, ["--experimental-strip-types", "--test", ".hidden.test.ts"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden.test.ts", { force: true });
if (h.status !== 0) { pass = false; detail.push(`hidden tests failed: ${(h.stdout + h.stderr).slice(-500)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
