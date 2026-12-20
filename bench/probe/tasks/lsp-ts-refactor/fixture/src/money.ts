export function formatMoney(amount: number, currency: string): string {
  const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : "£";
  return `${sym}${amount.toFixed(2)}`;
}
