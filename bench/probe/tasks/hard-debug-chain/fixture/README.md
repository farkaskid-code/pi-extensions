# Invoicing rules

- Line total = price * qty.
- Subtotal = sum of line totals.
- Discount codes:
  - `SAVE10`: 10% off when subtotal >= 100.
  - `SAVE20`: 20% off when subtotal >= 200.
  - Any other code: no discount.
- Discounted subtotal = round2(subtotal * (1 - discount rate)).
- Tax = round2(discounted subtotal * taxRate).
- Total = round2(discounted subtotal + tax).
