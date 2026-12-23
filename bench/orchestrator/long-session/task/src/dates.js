import { createError, ERROR_CODES } from "./errors.js";

export function parseDuration(input) {
  const text = String(input).trim();
  const match = /^(\d+)([mhd])$/.exec(text);
  if (!match) {
    throw createError(ERROR_CODES.INVALID_DURATION, `Invalid duration: ${text}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const ms =
    unit === "m"
      ? amount * 60_000
      : unit === "h"
        ? amount * 3_600_000
        : amount * 3_600_000;
  return ms;
}

export function addDuration(date, input) {
  return new Date(new Date(date).getTime() + parseDuration(input));
}

export function formatDate(date) {
  return new Date(date).toISOString();
}
