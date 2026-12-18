import test from "node:test";
import assert from "node:assert/strict";
import { buildInvoice } from "../src/invoice.js";

test("invoice with discount and tax", () => {
  const inv = buildInvoice({ items: [{ price: 50, qty: 2 }], discountCode: "SAVE10" }, 0.1);
  assert.equal(inv.discounted, 90);
  assert.equal(inv.tax, 9);
  assert.equal(inv.shipping, 10);
  assert.equal(inv.fee, 5);
  assert.equal(inv.total, 114);
  assert.equal(inv.formatted, "$114.00");
});
