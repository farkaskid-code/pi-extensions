/**
 * Splitting assistant replies into Telegram-sized messages (4096 chars).
 * Breaks prefer a newline, then a space, within the last window; otherwise
 * cuts hard at the limit so progress is always made.
 */

import { MAX_MESSAGE_CHARS } from "./config.ts";

export function chunkText(text: string, maxChars: number = MAX_MESSAGE_CHARS): string[] {
  if (maxChars < 1) throw new RangeError("maxChars must be >= 1");
  if (text.length === 0) return [];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    let cut = window.lastIndexOf("\n");
    if (cut < 0) cut = window.lastIndexOf(" ");
    if (cut < 0) cut = maxChars;
    else cut += 1; // keep the separator with the previous chunk
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}
