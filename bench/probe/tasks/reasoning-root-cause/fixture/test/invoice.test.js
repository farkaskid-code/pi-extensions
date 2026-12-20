import test from "node:test";
import assert from "node:assert/strict";
import { buildInvoice } from "../src/invoice.js";

test("tax is rounded to 2 decimals", () => {
  assert.equal(buildInvoice(33.33).tax, 3.33);
});
