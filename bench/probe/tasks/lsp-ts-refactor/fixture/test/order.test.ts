import test from "node:test";
import assert from "node:assert/strict";
import {
  addMoney,
  buildReceipt,
  formatMoney,
  formatStatus,
  orderSubtotal,
  orderTotal,
  refundedIds,
  scaleMoney,
  summarizeByCurrency,
  type Order,
} from "../src/index.ts";

const samplePaid: Order = {
  id: "ord-1",
  customerEmail: "ada@example.com",
  items: [
    { sku: "A", qty: 2, unitPrice: { cents: 1250, currency: "USD" } },
    { sku: "B", qty: 1, unitPrice: { cents: 500, currency: "USD" } },
  ],
  status: { kind: "paid", paidAt: "2026-01-01", receiptId: "R-10" },
  discountPct: 10,
};

const sampleDraft: Order = {
  id: "ord-2",
  items: [{ sku: "C", qty: 1, unitPrice: { cents: 2000, currency: "EUR" } }],
  status: { kind: "draft" },
};

const sampleRefunded: Order = {
  id: "ord-3",
  items: [{ sku: "D", qty: 1, unitPrice: { cents: 1500, currency: "GBP" } }],
  status: { kind: "refunded", refundedAt: "2026-01-02", reason: "damaged" },
};

test("money helpers", () => {
  assert.deepEqual(addMoney({ cents: 100, currency: "USD" }, { cents: 250, currency: "USD" }), {
    cents: 350,
    currency: "USD",
  });
  assert.deepEqual(scaleMoney({ cents: 333, currency: "EUR" }, 0.5), {
    cents: 167,
    currency: "EUR",
  });
  assert.equal(formatMoney({ cents: 1250, currency: "USD" }), "$12.50");
  assert.equal(formatMoney({ cents: 505, currency: "EUR" }), "€5.05");
  assert.equal(formatMoney({ cents: 99, currency: "GBP" }), "£0.99");
});

test("pricing and receipt", () => {
  assert.deepEqual(orderSubtotal(samplePaid), { cents: 3000, currency: "USD" });
  assert.deepEqual(orderTotal(samplePaid), { cents: 2700, currency: "USD" });
  assert.equal(formatStatus(sampleDraft.status), "DRAFT");
  assert.equal(
    buildReceipt(samplePaid),
    "ord-1 | PAID (R-10 at 2026-01-01) | $27.00 | ada@example.com",
  );
  assert.equal(buildReceipt(sampleDraft), "ord-2 | DRAFT | €20.00 | guest");
});

test("report", () => {
  const summary = summarizeByCurrency([samplePaid, sampleDraft, sampleRefunded]);
  assert.deepEqual(summary, { USD: { cents: 2700, currency: "USD" } });
  assert.deepEqual(refundedIds([samplePaid, sampleDraft, sampleRefunded]), ["ord-3"]);
});
