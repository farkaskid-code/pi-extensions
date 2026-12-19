import { formatMoney } from "./money.ts";
import { orderTotal } from "./pricing.ts";
import type { Order } from "./types.ts";

export function formatStatus(status: string): string {
  return status.toUpperCase();
}

export function buildReceipt(order: Order): string {
  const currency = order.items[0]?.currency ?? "USD";
  const total = formatMoney(orderTotal(order), currency);
  return `${order.id} | ${formatStatus(order.status)} | ${total} | ${order.customerEmail}`;
}
