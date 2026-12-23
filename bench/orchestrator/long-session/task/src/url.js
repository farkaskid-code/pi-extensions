import { createError, ERROR_CODES } from "./errors.js";

export function parseUrl(input) {
  const text = String(input).trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw createError(ERROR_CODES.INVALID_URL, `Invalid URL: ${text}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw createError(ERROR_CODES.INVALID_URL, `Unsupported URL: ${text}`);
  }
  return url;
}

export function normalizeUrl(input) {
  const url = parseUrl(input);
  return url.toString();
}
