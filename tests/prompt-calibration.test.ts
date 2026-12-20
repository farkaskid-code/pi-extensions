import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  listGuidelineFiles,
  resolveGuidelinesDir,
} from "../extensions/prompt-calibration/src/lib/config-io.ts";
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
  cycleVariant,
  isVariantName,
  listVariantNames,
  normalizeGuidelines,
  resolveGuidelines,
} from "../extensions/prompt-calibration/src/lib/guidelines.ts";

describe("prompt-calibration config", () => {
  it("normalizes valid patches and ignores invalid fields", () => {
    expect(
      normalizeConfigPatch({
        piDocs: true,
        guidelines: "  hi  ",
        guidelinesFile: " g.md ",
        guidelinesDir: " ~/.pi/agent/guidelines ",
        activeGuidelines: " combined ",
      }),
    ).toEqual({
      piDocs: true,
      guidelines: "hi",
      guidelinesFile: "g.md",
      guidelinesDir: "~/.pi/agent/guidelines",
      activeGuidelines: "combined",
    });
    expect(
      normalizeConfigPatch({
        piDocs: "yes",
        guidelines: "  ",
        guidelinesFile: 42,
        guidelinesDir: "  ",
        activeGuidelines: 7,
      }),
    ).toEqual({});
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
    expect(
      envConfigPatch({
        PI_PROMPT_CALIBRATION_GUIDELINES_DIR: " /tmp/guidelines ",
        PI_PROMPT_CALIBRATION_ACTIVE_GUIDELINES: " combined ",
      }),
    ).toEqual({ guidelinesDir: "/tmp/guidelines", activeGuidelines: "combined" });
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
    expect(resolveGuidelines({ fileContent: " file ", variantContent: "variant" })).toBe("file");
    expect(resolveGuidelines({ variantContent: " variant " })).toBe("variant");
    expect(resolveGuidelines({})).toBe(DEFAULT_GUIDELINES);
  });

  it("validates and lists variant names", () => {
    expect(isVariantName("minimal")).toBe(true);
    expect(isVariantName("minimal-v3")).toBe(true);
    expect(isVariantName("../evil")).toBe(false);
    expect(isVariantName("a/b")).toBe(false);
    expect(isVariantName("..")).toBe(false);
    expect(listVariantNames(["b.md", "a.md", "notes.txt", "../x.md"])).toEqual(["a", "b"]);
  });

  it("resolves guidelines dirs with tilde expansion and cwd-relative paths", () => {
    expect(resolveGuidelinesDir("~/guidelines", "/work")).toBe(join(homedir(), "guidelines"));
    expect(resolveGuidelinesDir("~/guidelines", "/work")).not.toContain("~");
    expect(resolveGuidelinesDir("guidelines", "/work")).toBe("/work/guidelines");
    expect(resolveGuidelinesDir("/abs/guidelines", "/work")).toBe("/abs/guidelines");
  });

  it("lists guideline files but skips directories", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-guidelines-"));
    try {
      await writeFile(join(dir, "a.md"), "a");
      await writeFile(join(dir, "notes.txt"), "n");
      await mkdir(join(dir, "dir.md"));
      expect((await listGuidelineFiles(dir)).sort()).toEqual(["a.md", "notes.txt"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("cycles variants with wrap-around", () => {
    const names = ["combined", "minimal", "minimal-v3"];
    expect(cycleVariant(names, "minimal", "next")).toBe("minimal-v3");
    expect(cycleVariant(names, "minimal-v3", "next")).toBe("combined");
    expect(cycleVariant(names, "minimal", "prev")).toBe("combined");
    expect(cycleVariant(names, "combined", "prev")).toBe("minimal-v3");
    expect(cycleVariant(names, undefined, "next")).toBe("combined");
    expect(cycleVariant(names, undefined, "prev")).toBe("minimal-v3");
    expect(cycleVariant([], "minimal", "next")).toBeUndefined();
  });
});
