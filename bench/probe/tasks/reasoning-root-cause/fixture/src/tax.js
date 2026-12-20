import { TAX_RATE } from "./config.js";
export function computeTax(amount) {
  return Math.round(amount * TAX_RATE);
}
