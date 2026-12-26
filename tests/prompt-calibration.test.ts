import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadProfilesFile,
  resolveProfilesFile,
  saveProfilesFile,
  updateDefaultInProfilesFile,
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
  cycleProfile,
  emptyProfilesFile,
  getAvailableThinkingLevels,
  isProfileName,
  isThinkingLevel,
  listProfileNames,
  modelKey,
  normalizeGuidelines,
  normalizeProfilesFile,
  resolveProfileSelection,
} from "../extensions/prompt-calibration/src/lib/profiles.ts";
import {
  buildCalibrationMenuItems,
  currentCalibrationMenuValue,
  parseCalibrationMenuValue,
} from "../extensions/prompt-calibration/src/lib/menu.ts";

describe("prompt-calibration config", () => {
  it("normalizes valid patches and ignores invalid fields", () => {
    expect(
      normalizeConfigPatch({
        piDocs: true,
        profilesFile: " ~/.pi/agent/calibration-profiles.json ",
      }),
    ).toEqual({
      piDocs: true,
      profilesFile: "~/.pi/agent/calibration-profiles.json",
    });
    expect(
      normalizeConfigPatch({
        piDocs: "yes",
        profilesFile: "  ",
      }),
    ).toEqual({});
    expect(normalizeConfigPatch(null)).toEqual({});
    expect(normalizeConfigPatch([])).toEqual({});
  });

  it("parses env overrides", () => {
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "1" })).toEqual({ piDocs: true });
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "off" })).toEqual({ piDocs: false });
    expect(envConfigPatch({ PI_PROMPT_CALIBRATION_DOCS: "maybe" })).toEqual({});
    expect(
      envConfigPatch({ PI_PROMPT_CALIBRATION_PROFILES_FILE: " /tmp/profiles.json " }),
    ).toEqual({ profilesFile: "/tmp/profiles.json" });
  });

  it("merges patches in precedence order", () => {
    expect(mergeConfig({ piDocs: false }, { piDocs: true })).toEqual({ piDocs: true });
    expect(
      mergeConfig({ profilesFile: "a.json" }, { profilesFile: "b.json" }),
    ).toEqual({ piDocs: false, profilesFile: "b.json" });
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

describe("prompt-calibration profiles", () => {
  const model = "anthropic/claude-sonnet-4-5";

  it("builds model keys and validates names/levels", () => {
    expect(modelKey({ provider: "anthropic", id: "claude-sonnet-4-5" })).toBe(model);
    expect(modelKey({ provider: "openrouter", id: "anthropic/claude-sonnet-4-5" })).toBe(
      "openrouter/anthropic/claude-sonnet-4-5",
    );
    expect(isProfileName("minimal-v3")).toBe(true);
    expect(isProfileName("../evil")).toBe(false);
    expect(isProfileName("a/b")).toBe(false);
    expect(isProfileName("..")).toBe(false);
    expect(isProfileName("__proto__")).toBe(false);
    expect(isProfileName("constructor")).toBe(false);
    expect(isThinkingLevel("high")).toBe(true);
    expect(isThinkingLevel("turbo")).toBe(false);
    expect(normalizeGuidelines("  hello  ")).toBe("hello");
    expect(normalizeGuidelines("   ")).toBeUndefined();
    expect(normalizeGuidelines(42)).toBeUndefined();
  });

  it("normalizes a valid profiles file", () => {
    const { file, warnings } = normalizeProfilesFile({
      version: 1,
      models: {
        [model]: {
          default: "minimal",
          profiles: {
            minimal: { guidelines: "  ship tight  ", thinkingLevel: "low" },
            deep: { thinkingLevel: "high" },
            bare: { guidelines: "only guidelines" },
          },
        },
      },
    });
    expect(warnings).toEqual([]);
    expect(file.models[model].default).toBe("minimal");
    expect(file.models[model].profiles).toEqual({
      minimal: { guidelines: "ship tight", thinkingLevel: "low" },
      deep: { thinkingLevel: "high" },
      bare: { guidelines: "only guidelines" },
    });
    // Insertion order is preserved: it is the cycle/menu order.
    expect(listProfileNames(file.models[model])).toEqual(["minimal", "deep", "bare"]);
  });

  it("skips invalid entries and reports warnings", () => {
    const { file, warnings } = normalizeProfilesFile({
      version: 2,
      models: {
        "bad-key": { profiles: { a: { guidelines: "x" } } },
        "provider/": { profiles: { a: { guidelines: "x" } } },
        " /id": { profiles: { a: { guidelines: "x" } } },
        [model]: {
          default: "missing",
          profiles: {
            ok: { guidelines: "fine" },
            "bad/name": { guidelines: "nope" },
            empty: {},
            badLevel: { guidelines: "x", thinkingLevel: "turbo" },
            notObject: "nope",
          },
        },
      },
    });
    expect(Object.keys(file.models)).toEqual([model]);
    expect(Object.keys(file.models[model].profiles)).toEqual(["ok"]);
    expect(file.models[model].default).toBeUndefined();
    expect(warnings.length).toBeGreaterThanOrEqual(6);
    expect(warnings.some((w) => w.includes("unsupported profiles version"))).toBe(true);
    expect(warnings.some((w) => w.includes("bad-key"))).toBe(true);
    expect(warnings.some((w) => w.includes("invalid thinkingLevel"))).toBe(true);
    expect(warnings.some((w) => w.includes("unknown profile"))).toBe(true);
  });

  it("treats null thinkingLevel as absent and warns on non-string guidelines", () => {
    const { file, warnings } = normalizeProfilesFile({
      version: 1,
      models: {
        [model]: {
          profiles: {
            nullLevel: { guidelines: "ok", thinkingLevel: null },
            badGuidelines: { guidelines: 42, thinkingLevel: "high" },
            onlyBadGuidelines: { guidelines: 42 },
          },
        },
      },
    });
    expect(file.models[model].profiles).toEqual({
      nullLevel: { guidelines: "ok" },
      badGuidelines: { thinkingLevel: "high" },
    });
    expect(warnings.some((w) => w.includes("ignoring guidelines"))).toBe(true);
    expect(warnings.some((w) => w.includes("needs guidelines or thinkingLevel"))).toBe(true);
  });

  it("handles non-object input", () => {
    expect(normalizeProfilesFile(null)).toEqual({ file: emptyProfilesFile(), warnings: [] });
    expect(normalizeProfilesFile([]).warnings).toEqual(["profiles file must be a JSON object"]);
    expect(normalizeProfilesFile({ models: [] }).warnings).toEqual([
      'profiles "models" must be an object',
    ]);
  });

  it("resolves session selection, explicit off, default, and none", () => {
    const modelProfiles = {
      default: "minimal",
      profiles: {
        minimal: { guidelines: "min" },
        deep: { guidelines: "deep", thinkingLevel: "high" as const },
      },
    };
    expect(resolveProfileSelection({ modelProfiles, sessionSelection: "deep" })).toEqual({
      name: "deep",
      profile: modelProfiles.profiles.deep,
      source: "session",
    });
    expect(resolveProfileSelection({ modelProfiles, sessionSelection: null })).toEqual({
      source: "off",
    });
    expect(resolveProfileSelection({ modelProfiles })).toEqual({
      name: "minimal",
      profile: modelProfiles.profiles.minimal,
      source: "default",
    });
    expect(resolveProfileSelection({ modelProfiles, sessionSelection: "gone" })).toEqual({
      name: "minimal",
      profile: modelProfiles.profiles.minimal,
      source: "default",
    });
    expect(resolveProfileSelection({ modelProfiles: undefined })).toEqual({ source: "none" });
    expect(
      resolveProfileSelection({
        modelProfiles: { profiles: { minimal: { guidelines: "min" } } },
      }),
    ).toEqual({ source: "none" });
  });

  it("cycles profiles with wrap-around", () => {
    const names = ["combined", "minimal", "minimal-v3"];
    expect(cycleProfile(names, "minimal", "next")).toBe("minimal-v3");
    expect(cycleProfile(names, "minimal-v3", "next")).toBe("combined");
    expect(cycleProfile(names, "minimal", "prev")).toBe("combined");
    expect(cycleProfile(names, "combined", "prev")).toBe("minimal-v3");
    expect(cycleProfile(names, undefined, "next")).toBe("combined");
    expect(cycleProfile(names, undefined, "prev")).toBe("minimal-v3");
    expect(cycleProfile([], "minimal", "next")).toBeUndefined();
  });

  it("derives available thinking levels from the model", () => {
    expect(getAvailableThinkingLevels(undefined)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(getAvailableThinkingLevels({ reasoning: false })).toEqual(["off"]);
    expect(getAvailableThinkingLevels({ reasoning: true })).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(
      getAvailableThinkingLevels({
        reasoning: true,
        thinkingLevelMap: { xhigh: "xhigh", max: null },
      }),
    ).toEqual(["off", "minimal", "low", "medium", "high", "xhigh"]);
  });

  it("builds combined menu items and parses values", () => {
    const modelProfiles = {
      default: "focused",
      profiles: {
        focused: { guidelines: "focus", thinkingLevel: "high" as const },
        quick: { thinkingLevel: "low" as const },
      },
    };
    const items = buildCalibrationMenuItems({
      modelProfiles,
      model: { reasoning: true },
    });
    expect(items.map((item) => item.value)).toEqual([
      "profile:focused",
      "profile:quick",
      "stock",
      "level:off",
      "level:minimal",
      "level:low",
      "level:medium",
      "level:high",
    ]);
    expect(items[0]).toMatchObject({
      label: "focused",
      description: "profile · high",
      kind: "profile",
    });
    expect(items[1]).toMatchObject({
      label: "quick",
      description: "profile · low",
      kind: "profile",
    });
    expect(items[2]).toMatchObject({
      label: "stock",
      description: "no profile (stock Pi)",
      kind: "off",
    });
    expect(items[3]).toMatchObject({ label: "off", kind: "level" });

    expect(
      currentCalibrationMenuValue({ activeProfileName: "focused", currentThinkingLevel: "high" }),
    ).toBe("profile:focused");
    expect(currentCalibrationMenuValue({ currentThinkingLevel: "high" })).toBe("level:high");
    expect(parseCalibrationMenuValue("profile:focused")).toEqual({
      kind: "profile",
      name: "focused",
    });
    expect(parseCalibrationMenuValue("level:high")).toEqual({ kind: "level", name: "high" });
    expect(parseCalibrationMenuValue("stock")).toEqual({ kind: "off", name: "stock" });
  });
});

describe("prompt-calibration profiles file I/O", () => {
  const model = "anthropic/claude-sonnet-4-5";

  it("resolves profiles paths with tilde expansion and cwd-relative paths", () => {
    expect(resolveProfilesFile("~/profiles.json", "/work")).toBe(join(homedir(), "profiles.json"));
    expect(resolveProfilesFile("profiles.json", "/work")).toBe("/work/profiles.json");
    expect(resolveProfilesFile("/abs/profiles.json", "/work")).toBe("/abs/profiles.json");
  });

  it("loads a missing file as empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-profiles-"));
    try {
      const loaded = await loadProfilesFile(join(dir, "missing.json"));
      expect(loaded.exists).toBe(false);
      expect(loaded.file).toEqual(emptyProfilesFile());
      expect(loaded.warnings).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("loads valid JSON and reports invalid JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-profiles-"));
    try {
      const validPath = join(dir, "valid.json");
      await writeFile(
        validPath,
        JSON.stringify({
          version: 1,
          models: { [model]: { profiles: { minimal: { guidelines: "min" } } } },
        }),
      );
      const valid = await loadProfilesFile(validPath);
      expect(valid.exists).toBe(true);
      expect(valid.warnings).toEqual([]);
      expect(valid.file.models[model].profiles.minimal.guidelines).toBe("min");

      const invalidPath = join(dir, "invalid.json");
      await writeFile(invalidPath, "{not json");
      const invalid = await loadProfilesFile(invalidPath);
      expect(invalid.exists).toBe(true);
      expect(invalid.file).toEqual(emptyProfilesFile());
      expect(invalid.warnings[0]).toContain("failed to read profiles file");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("saves profiles atomically and reloads them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-profiles-"));
    try {
      const path = join(dir, "nested", "profiles.json");
      await saveProfilesFile(path, {
        version: 1,
        models: { [model]: { profiles: { minimal: { guidelines: "min" } } } },
      });
      const loaded = await loadProfilesFile(path);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.file.models[model].profiles.minimal.guidelines).toBe("min");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("saves and updates defaults while preserving unknown fields", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-profiles-"));
    try {
      const path = join(dir, "nested", "profiles.json");
      await mkdir(join(dir, "nested"), { recursive: true });
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          extra: "keep me",
          models: {
            [model]: {
              profiles: {
                minimal: { guidelines: "min" },
                deep: { guidelines: "deep", thinkingLevel: "high" },
              },
            },
          },
        }),
      );

      expect(await updateDefaultInProfilesFile(path, model, "minimal")).toEqual({ ok: true });
      let loaded = await loadProfilesFile(path);
      expect(loaded.file.models[model].default).toBe("minimal");

      expect(await updateDefaultInProfilesFile(path, model, undefined)).toEqual({ ok: true });
      loaded = await loadProfilesFile(path);
      expect(loaded.file.models[model].default).toBeUndefined();

      const unknownProfile = await updateDefaultInProfilesFile(path, model, "missing");
      expect(unknownProfile.ok).toBe(false);
      const unknownModel = await updateDefaultInProfilesFile(path, "x/y", "minimal");
      expect(unknownModel.ok).toBe(false);

      const raw = JSON.parse(await readFile(path, "utf8"));
      expect(raw.version).toBe(1);
      expect(raw.extra).toBe("keep me");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to update invalid JSON or missing files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-profiles-"));
    try {
      const missing = await updateDefaultInProfilesFile(join(dir, "missing.json"), model, "minimal");
      expect(missing.ok).toBe(false);

      const invalidPath = join(dir, "invalid.json");
      await writeFile(invalidPath, "{not json");
      const invalid = await updateDefaultInProfilesFile(invalidPath, model, "minimal");
      expect(invalid.ok).toBe(false);
      expect(await readFile(invalidPath, "utf8")).toBe("{not json");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
