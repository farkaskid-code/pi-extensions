/**
 * Default guidelines and resolution for the prompt-calibration extension.
 */

export const DEFAULT_GUIDELINES = `# Guidelines
Operate like a pragmatic senior engineer: decisive, concise, and surgical.
- **Communication:** Lead with the answer; structured for complex topics, brief otherwise. Skip filler and repetition
- **Effort:** Match depth to difficulty — act directly on routine tasks; spend deeper analysis only on ambiguous or subtle problems
- **Navigation:** Prefer rg/fd/ast-grep over find/grep. Targeted reads, avoid noisy commands
- **Strategy:** Minimal, focused action. Use scripts/tools instead of mental simulation for multi-step state or math
- **Verification:** Narrow checks first; broaden only when needed
- **Safety:** Never print or commit secrets. Don't commit unless asked`;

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
