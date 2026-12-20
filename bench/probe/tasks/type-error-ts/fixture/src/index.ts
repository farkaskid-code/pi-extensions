import { firstWord } from "./format.js";

export function label(name: string): string {
  return firstWord(name).toUpperCase();
}
