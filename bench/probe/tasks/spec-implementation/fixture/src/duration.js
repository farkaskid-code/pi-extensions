const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

export function parseDuration(input) {
  const match = /^(\d+)([a-z]+)$/.exec(input.trim());
  if (!match) throw new Error("invalid duration");
  const [, value, unit] = match;
  return Number(value) * UNITS[unit];
}
