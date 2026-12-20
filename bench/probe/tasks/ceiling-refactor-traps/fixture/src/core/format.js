export function formatPrice(cents) {
  return "$" + (cents / 100).toFixed(2);
}

export function formatPriceUSD(cents) {
  return "USD " + (cents / 100).toFixed(2);
}
