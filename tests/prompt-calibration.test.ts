import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  envConfigPatch,
  mergeConfig,
  normalizeConfigPatch,
} from "../extensions/prompt-calibration/src/lib/config.ts";
import {
  DOCS_DISABLED_PLACEHOLDER,
  applyDocsToggle,
  formatDocsStatus,
  resolveDocsEnabled,
} from "../extensions/prompt-calibration/src/lib/docs.ts";
import {
  DEFAULT_GUIDELINES,
  normalizeGuidelines,
  resolveGuidelines,
} from "../extensions/prompt-calibration/src/lib/guidelines.ts";

describe("prompt-calibration config", () => {
  it("normalizes valid patches and ignores invalid fields", () => {
    expect(
      normalizeConfigPatch({ piDocs: true, guidelines: "  hi  ", guidelinesFile: " g.md " }),
    ).toEqual({ piDocs: true, guidelines: "hi", guidelinesFile: "g.md" });
    expect(normalizeConfigPatch({ piDocs: "yes", guidelines: "  ", guidelinesFile: 42 })).toEqual(
      {},
    );
    expect(normalizeConfigPatch(null)).toEqual({});
    expect(normalizeConfigPatch([])).toEqual({});
  });

  it("parses env overrides", () => {
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "1" })).toEqual({ piDocs: true });
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "off" })).toEqual({ piDocs: false });
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "maybe" })).toEqual({});
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_GUIDELINES_FILE: " /tmp/g.md " })).toEqual({
      guidelinesFile: "/tmp/g.md",
    });
  });

  it("merges patches in precedence order and clears the other guidelines source", () => {
    expect(mergeConfig({ piDocs: false, guidelinesFile: "a.md" }, { piDocs: true })).toEqual({
      piDocs: true,
      guidelinesFile: "a.md",
    });
    expect(mergeConfig({ guidelines: "inline" }, { guidelinesFile: "b.md" })).toEqual({
      piDocs: false,
      guidelinesFile: "b.md",
    });
    expect(mergeConfig({ guidelinesFile: "a.md" }, { guidelines: "inline" })).toEqual({
      piDocs: false,
      guidelines: "inline",
    });
    expect(mergeConfig()).toEqual(DEFAULT_CONFIG);
  });
});

describe("prompt-calibration docs toggle", () => {
  it("resolves precedence: runtime > flag > config > default", () => {
    expect(resolveDocsEnabled({})).toBe(false);
    expect(resolveDocsEnabled({ config: true })).toBe(true);
    expect(resolveDocsEnabled({ flag: true, config: false })).toBe(true);
    expect(resolveDocsEnabled({ runtimeOverride: false, flag: true, config: true })).toBe(false);
    expect(resolveDocsEnabled({ runtimeOverride: true, flag: false, config: false })).toBe(true);
  });

  it("applies the disabled placeholder and restores on enable", () => {
    const sections: Record<string, string> = {};
    applyDocsToggle(sections, false);
    expect(sections.docs).toBe(DOCS_DISABLED_PLACEHOLDER);
    applyDocsToggle(sections, true);
    expect(sections.docs).toBeUndefined();
  });

  it("does not clobber a custom docs section when enabling", () => {
    const sections: Record<string, string> = { docs: "custom docs" };
    applyDocsToggle(sections, true);
    expect(sections.docs).toBe("custom docs");
  });

  it("formats status", () => {
    expect(formatDocsStatus(true)).toContain("enabled");
    expect(formatDocsStatus(false)).toContain("disabled");
  });
});

describe("prompt-calibration guidelines", () => {
  it("normalizes and resolves guidelines", () => {
    expect(normalizeGuidelines("  hello  ")).toBe("hello");
    expect(normalizeGuidelines("   ")).toBeUndefined();
    expect(normalizeGuidelines(42)).toBeUndefined();
    expect(resolveGuidelines({ inline: " inline ", fileContent: "file" })).toBe("inline");
    expect(resolveGuidelines({ fileContent: " file " })).toBe("file");
    expect(resolveGuidelines({})).toBe(DEFAULT_GUIDELINES);
  });
});
