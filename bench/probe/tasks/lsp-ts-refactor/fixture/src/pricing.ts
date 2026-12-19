import type { Order } from "./types.ts";

export function orderSubtotal(order: Order): number {
  let sum = 0;
  for (const item of order.items) {
    sum += item.unitPrice * item.qty;
  }
  return sum;
}

export function orderTotal(order: Order): number {
  const sub = orderSubtotal(order);
  const pct = order.discountPct ?? 0;
  return sub * (1 - pct / 100);
}
