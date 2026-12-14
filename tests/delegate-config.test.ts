import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  envConfigPatch,
  isDelegationBlockedByEnv,
  isThinkingLevel,
  mergeDelegateConfig,
  normalizeConfigPatch,
  parseDepth,
  resolveWorkerModel,
} from "../extensions/delegate/src/lib/config.ts";
import {
  ENV_DEPTH,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_DEPTH,
  ENV_MODEL,
  MAX_ALLOWED_CONCURRENCY,
  MAX_ALLOWED_DEPTH,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
} from "../extensions/delegate/src/lib/limits.ts";

describe("normalizeConfigPatch", () => {
  it("ignores non-objects and invalid field values", () => {
    expect(normalizeConfigPatch(null)).toEqual({});
    expect(normalizeConfigPatch([])).toEqual({});
    expect(
      normalizeConfigPatch({
        model: "   ",
        thinking: "bogus",
        maxDepth: "2",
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
        timeoutMs: 100,
        healthUrl: "http://192.168.137.1:8080/health",
      }),
    ).toEqual({
      model: "strata/qwen4",
      thinking: "xhigh",
      maxDepth: MAX_ALLOWED_DEPTH,
      maxConcurrency: 1,
      timeoutMs: MIN_TIMEOUT_MS,
      healthUrl: "http://192.168.137.1:8080/health",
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
});

describe("mergeDelegateConfig and env overrides", () => {
  it("layers global -> project -> env and clears healthUrl on null", () => {
    const merged = mergeDelegateConfig(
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
    const merged = mergeDelegateConfig(
      { model: "strata/qwen4", healthUrl: "http://192.168.137.1:8080/health" },
      envConfigPatch({ [ENV_MODEL]: "google/gemini-4-neon" }),
    );
    expect(merged.model).toBe("google/gemini-4-neon");
    expect(merged.healthUrl).toBeUndefined();
  });

  it("parses env concurrency and ignores malformed env integers", () => {
    expect(envConfigPatch({ [ENV_MAX_CONCURRENCY]: "3", [ENV_MAX_DEPTH]: "abc" })).toEqual({
      maxConcurrency: 3,
    });
  });
});

describe("depth and model resolution", () => {
  it("tracks delegation depth and blocks when depth >= maxDepth", () => {
    expect(parseDepth({})).toBe(0);
    expect(parseDepth({ [ENV_DEPTH]: "2" })).toBe(2);
    expect(parseDepth({ [ENV_DEPTH]: "-1" })).toBe(0);

    expect(isDelegationBlockedByEnv({})).toBe(false);
    expect(isDelegationBlockedByEnv({ [ENV_DEPTH]: "1" })).toBe(true);
    expect(isDelegationBlockedByEnv({ [ENV_DEPTH]: "1", [ENV_MAX_DEPTH]: "2" })).toBe(false);
    expect(isDelegationBlockedByEnv({ [ENV_DEPTH]: "2", [ENV_MAX_DEPTH]: "2" })).toBe(true);
    expect(isDelegationBlockedByEnv({ [ENV_MAX_DEPTH]: "0" })).toBe(true);
  });

  it("resolves inherit to the active model and preserves explicit models", () => {
    expect(resolveWorkerModel("inherit", { provider: "strata", id: "qwen4" })).toBe("strata/qwen4");
    expect(resolveWorkerModel("INHERIT", { id: "qwen4" })).toBe("qwen4");
    expect(resolveWorkerModel("inherit", undefined)).toBeUndefined();
    expect(resolveWorkerModel("google/gemini-4-neon", { provider: "strata", id: "qwen4" })).toBe(
      "google/gemini-4-neon",
    );
  });

  it("validates thinking levels", () => {
    expect(isThinkingLevel("high")).toBe(true);
    expect(isThinkingLevel("xhigh")).toBe(true);
    expect(isThinkingLevel("ultra")).toBe(false);
  });
});
