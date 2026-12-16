import { computeTax } from "./tax.js";

export function buildInvoice(amount) {
  const tax = computeTax(amount);
  return { amount, tax, total: amount + tax };
}
