/**
 * Pi documentation section toggle for the prompt-calibration extension.
 *
 * The base system prompt always builds a `docs` section. Extensions can
 * overwrite it through `systemPromptOptions.sections`; the custom-sections
 * pass runs after the built-in sections, so setting `sections.docs` replaces
 * the built-in documentation text.
 */

export const DOCS_DISABLED_PLACEHOLDER = "Pi documentation is disabled for this session.";

export function resolveDocsEnabled(opts: {
  runtimeOverride?: boolean;
  flag?: boolean;
  config?: boolean;
}): boolean {
  if (opts.runtimeOverride !== undefined) return opts.runtimeOverride;
  if (opts.flag === true) return true;
  if (opts.config === true) return true;
  return false;
}

export function applyDocsToggle(sections: Record<string, string>, enabled: boolean): void {
  if (enabled) {
    if (sections.docs === DOCS_DISABLED_PLACEHOLDER) delete sections.docs;
  } else {
    sections.docs = DOCS_DISABLED_PLACEHOLDER;
  }
}

export function formatDocsStatus(enabled: boolean): string {
  return `prompt-calibration: Pi docs ${enabled ? "enabled" : "disabled"}`;
}
