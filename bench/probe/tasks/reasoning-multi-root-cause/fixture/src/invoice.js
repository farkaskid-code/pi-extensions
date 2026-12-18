import { discountRate } from "./discount.js";
import { computeTax } from "./tax.js";
import { round2 } from "./round.js";
import { shippingCost } from "./shipping.js";
import { serviceFee } from "./fees.js";
import { formatCents } from "./currency.js";

export function buildInvoice(order, taxRate) {
  const subtotal = order.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const rate = discountRate(order.discountCode, subtotal);
  const discounted = round2(subtotal * (1 - rate));
  const tax = computeTax(subtotal, taxRate);
  const shipping = shippingCost(discounted);
  const fee = serviceFee(subtotal);
  const total = round2(discounted + tax + shipping + fee);
  return { subtotal, discounted, tax, shipping, fee, total, formatted: formatCents(total * 100) };
}
