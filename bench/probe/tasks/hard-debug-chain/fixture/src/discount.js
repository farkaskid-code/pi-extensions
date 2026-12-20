export function discountRate(code, subtotal) {
  if (code === "SAVE10" && subtotal > 100) return 0.1;
  if (code === "SAVE20" && subtotal > 200) return 0.2;
  return 0;
}
