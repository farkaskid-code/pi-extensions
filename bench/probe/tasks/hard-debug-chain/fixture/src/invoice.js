import { discountRate } from "./discount.js";
import { computeTax } from "./tax.js";
import { round2 } from "./round.js";

export function buildInvoice(order, taxRate) {
  const subtotal = order.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const rate = discountRate(order.discountCode, subtotal);
  const discounted = round2(subtotal * (1 - rate));
  const tax = computeTax(discounted, taxRate);
  return {
    subtotal,
    discounted,
    tax,
    total: round2(discounted + tax),
  };
}
