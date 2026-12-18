# Invoicing

- Line total = price * qty.
- Subtotal = sum of line totals.
- Discount codes: `SAVE10` = 10% off when subtotal >= 100; `SAVE20` = 20% off when subtotal >= 200; other codes = no discount.
- Discounted subtotal = round2(subtotal * (1 - discount rate)).
- Tax = round2(discounted subtotal * taxRate).
- Shipping = 0 when discounted subtotal >= 100, otherwise 10.
- Service fee = 5 when subtotal > 50, otherwise 0.
- Total = round2(discounted subtotal + tax + shipping + service fee).
- `formatCents(cents)` formats a cent amount as a dollar string with 2 decimal places (e.g., `1234` -> `"$12.34"`).
