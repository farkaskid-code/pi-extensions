import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  envConfigPatch,
  expandHomePath,
  isThinkingLevel,
  isThinkingSetting,
  mergeOrchestratorConfig,
  normalizeConfigPatch,
  parseSerialEnv,
  contextWindowForChild,
  resolveModel,
  resolveModelForChild,
  resolveThinkingForChild,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  ENV_DEBUG_DIR,
  ENV_MAX_CHILDREN,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_RUNS,
  ENV_MODEL,
  ENV_SERIAL,
  ENV_THINKING,
  ENV_TIMEOUT_MS,
  MAX_ALLOWED_CHILDREN,
  MAX_ALLOWED_CONCURRENCY,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
} from "../extensions/orchestrator/src/lib/limits.ts";

describe("normalizeConfigPatch", () => {
  it("ignores non-objects and invalid field values", () => {
    expect(normalizeConfigPatch(null)).toEqual({});
    expect(normalizeConfigPatch([])).toEqual({});
    expect(
      normalizeConfigPatch({
        model: "   ",
        thinking: "bogus",
        maxConcurrency: "2",
        serial: "yes",
      }),
    ).toEqual({});
  });

  it("clamps numeric bounds and accepts valid fields", () => {
    expect(
      normalizeConfigPatch({
        model: " strata/qwen4 ",
        thinking: "xhigh",
        maxConcurrency: 0,
        maxChildren: 999,
        timeoutMs: 100,
        serial: true,
        defaultEnabled: true,
        debugDir: " /tmp/orch-debug ",
      }),
    ).toEqual({
      model: "strata/qwen4",
      thinking: "xhigh",
      maxConcurrency: 1,
      maxChildren: MAX_ALLOWED_CHILDREN,
      timeoutMs: MIN_TIMEOUT_MS,
      serial: true,
      defaultEnabled: true,
      debugDir: "/tmp/orch-debug",
    });

    expect(
      normalizeConfigPatch({
        maxConcurrency: 50,
        timeoutMs: 999_999_999,
      }),
    ).toEqual({
      maxConcurrency: MAX_ALLOWED_CONCURRENCY,
      timeoutMs: MAX_TIMEOUT_MS,
    });
  });

  it("accepts maxRuns and the legacy maxChildren alias", () => {
    expect(normalizeConfigPatch({ maxRuns: 3 })).toEqual({ maxChildren: 3 });
    expect(normalizeConfigPatch({ maxRuns: 3, maxChildren: 5 })).toEqual({
      maxChildren: 3,
    });
    expect(envConfigPatch({ [ENV_MAX_RUNS]: "6" })).toEqual({ maxChildren: 6 });
    expect(
      envConfigPatch({ [ENV_MAX_RUNS]: "6", [ENV_MAX_CHILDREN]: "2" }),
    ).toEqual({ maxChildren: 6 });
  });
});

describe("mergeOrchestratorConfig and env overrides", () => {
  it("layers global -> project -> env", () => {
    const merged = mergeOrchestratorConfig(
      { model: "strata/qwen4", maxConcurrency: 1 },
      { maxConcurrency: 2 },
      envConfigPatch({ [ENV_MODEL]: "google/gemini-4-neon" }),
    );
    expect(merged).toEqual({
      ...DEFAULT_CONFIG,
      model: "google/gemini-4-neon",
      maxConcurrency: 2,
    });
  });

  it("forces maxConcurrency to 1 in serial mode", () => {
    const merged = mergeOrchestratorConfig({ maxConcurrency: 4, serial: true });
    expect(merged.maxConcurrency).toBe(1);
    expect(merged.serial).toBe(true);
  });

  it("parses env overrides and ignores malformed values", () => {
    expect(
      envConfigPatch({
        [ENV_MAX_CONCURRENCY]: "3",
        [ENV_MAX_CHILDREN]: "4",
        [ENV_TIMEOUT_MS]: "120000",
        [ENV_SERIAL]: "on",
        [ENV_THINKING]: "low",
        [ENV_DEBUG_DIR]: "/tmp/orch-debug",
      }),
    ).toEqual({
      maxConcurrency: 3,
      maxChildren: 4,
      timeoutMs: 120000,
      serial: true,
      thinking: "low",
      debugDir: "/tmp/orch-debug",
    });
  });
});

describe("serial, model, and thinking resolution", () => {
  it("tracks serial env", () => {
    expect(parseSerialEnv({})).toBe(false);
    expect(parseSerialEnv({ [ENV_SERIAL]: "1" })).toBe(true);
    expect(parseSerialEnv({ [ENV_SERIAL]: "off" })).toBe(false);
  });

  it("resolves inherit to the active model and preserves explicit models", () => {
    expect(resolveModel("inherit", { provider: "strata", id: "qwen4" })).toBe("strata/qwen4");
    expect(resolveModel("INHERIT", { id: "qwen4" })).toBe("qwen4");
    expect(resolveModel("inherit", undefined)).toBeUndefined();
    expect(resolveModel("google/gemini-4-neon", { provider: "strata", id: "qwen4" })).toBe(
      "google/gemini-4-neon",
    );
  });

  it("honors explicit override, then configured model", () => {
    const config = mergeOrchestratorConfig({ model: "default/model" });
    expect(resolveModelForChild(config, undefined, { provider: "p", id: "m" })).toBe(
      "default/model",
    );
    expect(resolveModelForChild(config, "override/model", { provider: "p", id: "m" })).toBe(
      "override/model",
    );
    expect(
      resolveModelForChild(mergeOrchestratorConfig({ model: "inherit" }), undefined, {
        provider: "p",
        id: "m",
      }),
    ).toBe("p/m");
  });

  it("contextWindowForChild only returns the window for the inherited model", () => {
    const active = { provider: "p", id: "m", contextWindow: 200000 };
    expect(contextWindowForChild("p/m", active)).toBe(200000);
    expect(contextWindowForChild("m", active)).toBe(200000);
    expect(contextWindowForChild("other/model", active)).toBeUndefined();
    expect(contextWindowForChild(undefined, active)).toBeUndefined();
    expect(contextWindowForChild("p/m", { provider: "p", id: "m", contextWindow: 0 })).toBeUndefined();
  });

  it("honors explicit thinking override, then configured thinking", () => {
    const config = mergeOrchestratorConfig({ thinking: "inherit" });
    expect(resolveThinkingForChild(config, undefined, "medium")).toBe("medium");
    expect(resolveThinkingForChild(config, "xhigh", "medium")).toBe("xhigh");
    expect(resolveThinkingForChild(config, undefined, undefined)).toBeUndefined();

    const fixed = mergeOrchestratorConfig({ thinking: "low" });
    expect(resolveThinkingForChild(fixed, undefined, "medium")).toBe("low");
  });

  it("expands leading ~ in paths", () => {
    expect(expandHomePath("~/orch-debug", "/home/user")).toBe("/home/user/orch-debug");
    expect(expandHomePath("~", "/home/user")).toBe("/home/user");
    expect(expandHomePath("/tmp/orch-debug", "/home/user")).toBe("/tmp/orch-debug");
    expect(expandHomePath("relative/path", "/home/user")).toBe("relative/path");
  });

  it("validates thinking levels and settings", () => {
    expect(isThinkingLevel("high")).toBe(true);
    expect(isThinkingLevel("ultra")).toBe(false);
    expect(isThinkingSetting("inherit")).toBe(true);
    expect(isThinkingSetting("high")).toBe(true);
    expect(isThinkingSetting("bogus")).toBe(false);
  });
});
