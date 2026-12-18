/**
 * Default guidelines and resolution for the prompt-calibration extension.
 */

export const DEFAULT_GUIDELINES = `Ship clean, tight work: handle edge cases up front and keep responses brief.
Never print or commit secrets, and don't commit unless asked.`;

export function normalizeGuidelines(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Resolve the guidelines text: inline config wins over a guidelines file, which
 * wins over the built-in default.
 */
export function resolveGuidelines(opts: {
  inline?: string;
  fileContent?: string;
}): string {
  return (
    normalizeGuidelines(opts.inline) ??
    normalizeGuidelines(opts.fileContent) ??
    DEFAULT_GUIDELINES
  );
}
