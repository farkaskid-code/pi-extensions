export function serviceFee(subtotal) {
  return subtotal >= 50 ? 5 : 0;
}
