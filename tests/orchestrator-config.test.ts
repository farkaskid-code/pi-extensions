import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  childContextPool,
  effectiveMaxConcurrency,
  envConfigPatch,
  expandHomePath,
  isThinkingLevel,
  isThinkingSetting,
  mergeOrchestratorConfig,
  normalizeConfigPatch,
  parseDepth,
  parseSerialEnv,
  resolveChildMaxDepth,
  resolveModel,
  resolveModelForDepth,
  resolveThinkingForDepth,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  ENV_CONTEXT_BUDGET_RESERVE,
  ENV_CONTEXT_BUDGET_TOTAL,
  ENV_DEBUG_DIR,
  ENV_DEFAULT_CHILD_CONTEXT_BUDGET,
  ENV_DEPTH,
  ENV_HEALTH_URL,
  ENV_MAX_CHILDREN,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_DEPTH,
  ENV_MAX_TOTAL_AGENTS,
  ENV_MODEL,
  ENV_SERIAL,
  ENV_SERVER_CONTEXT_SLOTS,
  ENV_THINKING,
  MAX_ALLOWED_CHILDREN,
  MAX_ALLOWED_CONTEXT_TOKENS,
  MAX_ALLOWED_CONCURRENCY,
  MAX_ALLOWED_DEPTH,
  MAX_ALLOWED_SERVER_SLOTS,
  MAX_ALLOWED_TOTAL_AGENTS,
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
        maxDepth: "2",
        serial: "yes",
        healthUrl: "ftp://example.com/health",
      }),
    ).toEqual({});
  });

  it("clamps numeric bounds and accepts valid URLs or null to clear healthUrl", () => {
    expect(
      normalizeConfigPatch({
        model: " strata/qwen4 ",
        thinking: "xhigh",
        maxDepth: 99,
        maxConcurrency: 0,
        maxChildren: 999,
        maxTotalAgents: 999,
        contextBudgetTotal: 999999999,
        contextBudgetReserve: 16000,
        serverContextSlots: 99,
        defaultChildContextBudget: 56000,
        timeoutMs: 100,
        serial: true,
        healthUrl: "http://192.168.137.1:8080/health",
        childExtensions: [" /tmp/guard.ts ", ""],
        defaultEnabled: true,
        debugDir: " /tmp/orch-debug ",
      }),
    ).toEqual({
      model: "strata/qwen4",
      thinking: "xhigh",
      maxDepth: MAX_ALLOWED_DEPTH,
      maxConcurrency: 1,
      maxChildren: MAX_ALLOWED_CHILDREN,
      maxTotalAgents: MAX_ALLOWED_TOTAL_AGENTS,
      contextBudgetTotal: MAX_ALLOWED_CONTEXT_TOKENS,
      contextBudgetReserve: 16000,
      serverContextSlots: MAX_ALLOWED_SERVER_SLOTS,
      defaultChildContextBudget: 56000,
      timeoutMs: MIN_TIMEOUT_MS,
      serial: true,
      healthUrl: "http://192.168.137.1:8080/health",
      childExtensions: ["/tmp/guard.ts"],
      defaultEnabled: true,
      debugDir: "/tmp/orch-debug",
    });

    expect(
      normalizeConfigPatch({
        maxConcurrency: 50,
        timeoutMs: 999_999_999,
        healthUrl: null,
      }),
    ).toEqual({
      maxConcurrency: MAX_ALLOWED_CONCURRENCY,
      timeoutMs: MAX_TIMEOUT_MS,
      healthUrl: null,
    });
  });

  it("normalizes per-depth maps and drops invalid entries", () => {
    expect(
      normalizeConfigPatch({
        modelByDepth: { "1": " local/qwen ", "2": "", "0": "bad", "9": "bad", x: "bad" },
        thinkingByDepth: { "1": "high", "2": "inherit", "3": "bogus" },
      }),
    ).toEqual({
      modelByDepth: { "1": "local/qwen" },
      thinkingByDepth: { "1": "high", "2": "inherit" },
    });
  });
});

describe("mergeOrchestratorConfig and env overrides", () => {
  it("layers global -> project -> env and clears healthUrl on null", () => {
    const merged = mergeOrchestratorConfig(
      { model: "strata/qwen4", healthUrl: "http://localhost:8080/health", maxConcurrency: 1 },
      { maxConcurrency: 2, healthUrl: null },
      envConfigPatch({ [ENV_MODEL]: "google/gemini-4-neon", [ENV_MAX_DEPTH]: "2" }),
    );
    expect(merged).toEqual({
      ...DEFAULT_CONFIG,
      model: "google/gemini-4-neon",
      maxDepth: 2,
      maxConcurrency: 2,
    });
    expect(merged.healthUrl).toBeUndefined();
  });

  it("drops inherited healthUrl when a higher layer switches to a different model", () => {
    const merged = mergeOrchestratorConfig(
      { model: "strata/qwen4", healthUrl: "http://192.168.137.1:8080/health" },
      envConfigPatch({ [ENV_MODEL]: "google/gemini-4-neon" }),
    );
    expect(merged.model).toBe("google/gemini-4-neon");
    expect(merged.healthUrl).toBeUndefined();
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
        [ENV_MAX_TOTAL_AGENTS]: "12",
        [ENV_CONTEXT_BUDGET_TOTAL]: "128000",
        [ENV_CONTEXT_BUDGET_RESERVE]: "16000",
        [ENV_SERVER_CONTEXT_SLOTS]: "2",
        [ENV_DEFAULT_CHILD_CONTEXT_BUDGET]: "56000",
        [ENV_MAX_DEPTH]: "abc",
        [ENV_SERIAL]: "on",
        [ENV_THINKING]: "low",
        [ENV_HEALTH_URL]: "http://127.0.0.1:8080/health",
        [ENV_DEBUG_DIR]: "/tmp/orch-debug",
      }),
    ).toEqual({
      maxConcurrency: 3,
      maxChildren: 4,
      maxTotalAgents: 12,
      contextBudgetTotal: 128000,
      contextBudgetReserve: 16000,
      serverContextSlots: 2,
      defaultChildContextBudget: 56000,
      serial: true,
      thinking: "low",
      healthUrl: "http://127.0.0.1:8080/health",
      debugDir: "/tmp/orch-debug",
    });
  });
});

describe("depth, serial, model, and thinking resolution", () => {
  it("tracks depth and serial env", () => {
    expect(parseDepth({})).toBe(0);
    expect(parseDepth({ [ENV_DEPTH]: "2" })).toBe(2);
    expect(parseDepth({ [ENV_DEPTH]: "-1" })).toBe(0);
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

  it("honors explicit override, per-depth config, then default model", () => {
    const config = mergeOrchestratorConfig({
      model: "default/model",
      modelByDepth: { "1": "depth/one", "2": "depth/two" },
    });
    expect(resolveModelForDepth(config, 1, undefined, { provider: "p", id: "m" })).toBe("depth/one");
    expect(resolveModelForDepth(config, 2, "override/model", { provider: "p", id: "m" })).toBe(
      "override/model",
    );
    expect(resolveModelForDepth(config, 3, undefined, { provider: "p", id: "m" })).toBe(
      "default/model",
    );
    expect(
      resolveModelForDepth(mergeOrchestratorConfig({ model: "inherit" }), 1, undefined, {
        provider: "p",
        id: "m",
      }),
    ).toBe("p/m");
  });

  it("honors explicit thinking override, per-depth config, then inherit", () => {
    const config = mergeOrchestratorConfig({
      thinking: "inherit",
      thinkingByDepth: { "1": "high", "2": "low" },
    });
    expect(resolveThinkingForDepth(config, 1, undefined, "medium")).toBe("high");
    expect(resolveThinkingForDepth(config, 2, "xhigh", "medium")).toBe("xhigh");
    expect(resolveThinkingForDepth(config, 3, undefined, "medium")).toBe("medium");
    expect(resolveThinkingForDepth(config, 3, undefined, undefined)).toBeUndefined();
  });

  it("resolves child max depth from allowSubagents, depthBudget, and absolute maxDepth", () => {
    expect(
      resolveChildMaxDepth({ childDepth: 1, configMaxDepth: 3, allowSubagents: false }),
    ).toBe(1);
    expect(
      resolveChildMaxDepth({ childDepth: 1, configMaxDepth: 3, depthBudget: 1 }),
    ).toBe(2);
    expect(
      resolveChildMaxDepth({ childDepth: 2, configMaxDepth: 3, depthBudget: 5 }),
    ).toBe(3);
    expect(
      resolveChildMaxDepth({ childDepth: 1, configMaxDepth: 3, maxDepth: 2 }),
    ).toBe(2);
    expect(
      resolveChildMaxDepth({
        childDepth: 1,
        configMaxDepth: 3,
        maxDepth: 2,
        allowSubagents: false,
      }),
    ).toBe(1);
    expect(
      resolveChildMaxDepth({ childDepth: 1, configMaxDepth: 3, maxDepth: Number.NaN }),
    ).toBe(3);
    expect(
      resolveChildMaxDepth({
        childDepth: 1,
        configMaxDepth: 3,
        maxDepth: 1,
        depthBudget: 5,
      }),
    ).toBe(1);
    expect(
      resolveChildMaxDepth({
        childDepth: 1,
        configMaxDepth: 3,
        maxDepth: 2,
        depthBudget: 0,
      }),
    ).toBe(1);
  });

  it("computes effective concurrency and child context pool", () => {
    const disabled = mergeOrchestratorConfig({ maxConcurrency: 4, contextBudgetTotal: 0 });
    expect(effectiveMaxConcurrency(disabled)).toBe(4);
    expect(childContextPool(disabled)).toBe(0);

    const twoSlots = mergeOrchestratorConfig({
      maxConcurrency: 4,
      contextBudgetTotal: 128000,
      contextBudgetReserve: 16000,
      serverContextSlots: 2,
    });
    expect(effectiveMaxConcurrency(twoSlots)).toBe(2);
    expect(childContextPool(twoSlots)).toBe(112000);

    const oneSlot = mergeOrchestratorConfig({
      maxConcurrency: 4,
      contextBudgetTotal: 128000,
      contextBudgetReserve: 16000,
      serverContextSlots: 1,
    });
    expect(effectiveMaxConcurrency(oneSlot)).toBe(1);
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
