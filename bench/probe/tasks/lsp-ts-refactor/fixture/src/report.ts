import { orderTotal } from "./pricing.ts";
import type { Order } from "./types.ts";

export function summarizeByCurrency(orders: Order[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const o of orders) {
    if (o.status !== "paid") continue;
    const c = o.items[0]?.currency ?? "USD";
    out[c] = (out[c] ?? 0) + orderTotal(o);
  }
  return out;
}

export function refundedIds(orders: Order[]): string[] {
  return orders.filter((o) => o.status === "refunded").map((o) => o.id);
}
