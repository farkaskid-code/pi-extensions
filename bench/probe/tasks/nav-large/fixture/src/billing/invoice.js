export function computeInvoiceTotal(invoice) {
  const subtotal = invoice.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  return Math.round(subtotal * (1 + invoice.taxRate));
}
