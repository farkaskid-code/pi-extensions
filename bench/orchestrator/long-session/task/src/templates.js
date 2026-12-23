import { createError, ERROR_CODES } from "./errors.js";

export function renderTemplate(template, data) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (_, key) => String(data[key] ?? ""));
}
