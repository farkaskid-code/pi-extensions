# Ledger Refactor

Refactor the order ledger in `src/` from flat numeric amounts and string statuses to structured `Money` and discriminated-union `OrderStatus`:

1. `src/types.ts`:
   - `Currency = "USD" | "EUR" | "GBP"`
   - `Money = { cents: number; currency: Currency }`
   - `LineItem = { sku: string; qty: number; unitPrice: Money }`
   - `OrderStatus`:
     - `{ kind: "draft" }`
     - `{ kind: "paid"; paidAt: string; receiptId: string }`
     - `{ kind: "refunded"; refundedAt: string; reason: string }`
   - `Order = { id: string; customerEmail?: string; items: LineItem[]; status: OrderStatus; discountPct?: number }`

2. `src/money.ts`:
   - `addMoney(a: Money, b: Money): Money` — sums cents; throws `Error` if currencies differ.
   - `scaleMoney(m: Money, factor: number): Money` — returns `{ cents: Math.round(m.cents * factor), currency: m.currency }`.
   - `formatMoney(m: Money): string` — formats as `"<symbol><dollars>.<cents>"` using `$` (USD), `€` (EUR), `£` (GBP), e.g. `{ cents: 1250, currency: "USD" }` -> `"$12.50"`.

3. `src/pricing.ts`:
   - `orderSubtotal(order: Order): Money` — sums `scaleMoney(item.unitPrice, item.qty)` across `order.items`. Throws `Error` if `items` is empty or currencies differ.
   - `orderTotal(order: Order): Money` — applies `order.discountPct` (0–100) if present: `scaleMoney(subtotal, 1 - discountPct / 100)`.

4. `src/receipt.ts`:
   - `formatStatus(status: OrderStatus): string`:
     - `draft` -> `"DRAFT"`
     - `paid` -> `"PAID (<receiptId> at <paidAt>)"`
     - `refunded` -> `"REFUNDED (<reason> at <refundedAt>)"`
   - `buildReceipt(order: Order): string`:
     - Returns `"<order.id> | <status> | <formattedTotal> | <recipient>"` where `<recipient>` is `order.customerEmail ?? "guest"`.

5. `src/report.ts`:
   - `summarizeByCurrency(orders: Order[]): Partial<Record<Currency, Money>>` — sums `orderTotal(o)` for orders with `o.status.kind === "paid"`, grouped by currency.
   - `refundedIds(orders: Order[]): string[]` — returns IDs of orders with `o.status.kind === "refunded"`.

6. `src/index.ts`:
   - Re-export all public types and functions.

Do not modify `test/`. Both `npx tsc --noEmit` and `npm test` must pass.
