export function requireString(value, field, { allowEmpty = false } = {}) {
  if (typeof value !== "string") throw new TypeError(`${field} must be a string`);
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) throw new Error(`${field} must not be empty`);
  return trimmed;
}

export function requireObject(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  return value;
}
