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
  shouldEnableOnSessionStart,
  contextWindowForWorker,
  resolveModel,
  resolveModelForWorker,
  resolveThinkingForWorker,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  ENV_DEBUG_DIR,
  ENV_MAX_CONCURRENCY,
  ENV_MODEL,
  ENV_SERIAL,
  ENV_THINKING,
  ENV_TIMEOUT_MS,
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
        timeoutMs: 100,
        serial: true,
        defaultEnabled: true,
        debugDir: " /tmp/orch-debug ",
      }),
    ).toEqual({
      model: "strata/qwen4",
      thinking: "xhigh",
      maxConcurrency: 1,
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

  it("ignores legacy maxRuns/maxWorkers total-run limits", () => {
    expect(normalizeConfigPatch({ maxRuns: 3 })).toEqual({});
    expect(normalizeConfigPatch({ maxWorkers: 5 })).toEqual({});
    expect(envConfigPatch({ PI_ORCHESTRATOR_MAX_RUNS: "6" })).toEqual({});
    expect(envConfigPatch({ PI_ORCHESTRATOR_MAX_CHILDREN: "2" })).toEqual({});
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
        [ENV_TIMEOUT_MS]: "120000",
        [ENV_SERIAL]: "on",
        [ENV_THINKING]: "low",
        [ENV_DEBUG_DIR]: "/tmp/orch-debug",
      }),
    ).toEqual({
      maxConcurrency: 3,
      timeoutMs: 120000,
      serial: true,
      thinking: "low",
      debugDir: "/tmp/orch-debug",
    });
  });
});

describe("shouldEnableOnSessionStart", () => {
  it("persisted off blocks defaultEnabled, flag still overrides", () => {
    expect(shouldEnableOnSessionStart(false, false, true)).toBe(false);
    expect(shouldEnableOnSessionStart(false, true, true)).toBe(true);
    expect(shouldEnableOnSessionStart(false, true, false)).toBe(true);
  });

  it("persisted on wins over defaultEnabled off", () => {
    expect(shouldEnableOnSessionStart(true, false, false)).toBe(true);
    expect(shouldEnableOnSessionStart(true, false, true)).toBe(true);
  });

  it("falls back to defaultEnabled when nothing was persisted", () => {
    expect(shouldEnableOnSessionStart(undefined, false, true)).toBe(true);
    expect(shouldEnableOnSessionStart(undefined, false, false)).toBe(false);
    expect(shouldEnableOnSessionStart(undefined, true, false)).toBe(true);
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
    expect(resolveModelForWorker(config, undefined, { provider: "p", id: "m" })).toBe(
      "default/model",
    );
    expect(resolveModelForWorker(config, "override/model", { provider: "p", id: "m" })).toBe(
      "override/model",
    );
    expect(
      resolveModelForWorker(mergeOrchestratorConfig({ model: "inherit" }), undefined, {
        provider: "p",
        id: "m",
      }),
    ).toBe("p/m");
  });

  it("contextWindowForWorker only returns the window for the inherited model", () => {
    const active = { provider: "p", id: "m", contextWindow: 200000 };
    expect(contextWindowForWorker("p/m", active)).toBe(200000);
    expect(contextWindowForWorker("m", active)).toBe(200000);
    expect(contextWindowForWorker("other/model", active)).toBeUndefined();
    expect(contextWindowForWorker(undefined, active)).toBeUndefined();
    expect(contextWindowForWorker("p/m", { provider: "p", id: "m", contextWindow: 0 })).toBeUndefined();
  });

  it("honors explicit thinking override, then configured thinking", () => {
    const config = mergeOrchestratorConfig({ thinking: "inherit" });
    expect(resolveThinkingForWorker(config, undefined, "medium")).toBe("medium");
    expect(resolveThinkingForWorker(config, "xhigh", "medium")).toBe("xhigh");
    expect(resolveThinkingForWorker(config, undefined, undefined)).toBeUndefined();

    const fixed = mergeOrchestratorConfig({ thinking: "low" });
    expect(resolveThinkingForWorker(fixed, undefined, "medium")).toBe("low");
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
