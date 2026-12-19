/**
 * Default guidelines, variant selection, and resolution for the
 * prompt-calibration extension.
 */

export const DEFAULT_GUIDELINES = `Ship clean, tight work: handle edge cases up front and keep responses brief.
Never print or commit secrets, and don't commit unless asked.`;

export const DEFAULT_VARIANT = "minimal";

export function normalizeGuidelines(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** A variant name is a bare filename stem (no path separators or traversal). */
export function isVariantName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== "." && name !== "..";
}

/** Extract sorted variant names from directory entries (`.md` files only). */
export function listVariantNames(files: string[]): string[] {
  return files
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -3))
    .filter(isVariantName)
    .sort();
}

/** Cycle through variant names, wrapping around. */
export function cycleVariant(
  names: string[],
  current: string | undefined,
  direction: "next" | "prev",
): string | undefined {
  if (names.length === 0) return undefined;
  const index = current ? names.indexOf(current) : -1;
  if (index === -1) return direction === "next" ? names[0] : names[names.length - 1];
  const delta = direction === "next" ? 1 : -1;
  return names[(index + delta + names.length) % names.length];
}

/**
 * Resolve the guidelines text: inline config wins over a guidelines file, which
 * wins over a selected variant, which wins over the built-in default.
 */
export function resolveGuidelines(opts: {
  inline?: string;
  fileContent?: string;
  variantContent?: string;
}): string {
  return (
    normalizeGuidelines(opts.inline) ??
    normalizeGuidelines(opts.fileContent) ??
    normalizeGuidelines(opts.variantContent) ??
    DEFAULT_GUIDELINES
  );
}
