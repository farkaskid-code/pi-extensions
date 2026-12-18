export function discountRate(code, subtotal) {
  const threshold = code === "SAVE10" ? 100 : 200;
  const rate = code === "SAVE10" ? 0.1 : code === "SAVE20" ? 0.2 : 0;
  return subtotal > threshold ? rate : 0;
}
