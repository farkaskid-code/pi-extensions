import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  mergeOrchestratorConfig,
  normalizeChildDefaults,
  resolveChildModel,
  resolveChildThinking,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  normalizeProfilesFile,
  parseChildrenCommand,
  resolveProfile,
} from "../extensions/orchestrator/src/lib/profiles.ts";
import type { ChildAgentOptions } from "../extensions/orchestrator/src/lib/child.ts";
import type { WorkerSnapshot } from "../extensions/orchestrator/src/lib/events.ts";
import { SubagentManager, type ChildHandle } from "../extensions/orchestrator/src/lib/manager.ts";
import type { ChildQuestion, ChildResult, ChildStatus, ChildSummary } from "../extensions/orchestrator/src/lib/types.ts";

const SAMPLE_FILE = {
  version: 1,
  models: {
    "strata/qwen4": {
      default: "quick",
      profiles: {
        quick: { guidelines: "Be quick and tight.", thinkingLevel: "low" },
        deep: { guidelines: "Think carefully.", thinkingLevel: "high" },
      },
    },
    "other/model": {
      profiles: { plain: { guidelines: "Plain guidelines." } },
    },
  },
};

describe("parseChildrenCommand", () => {
  it("parses set with model only, explicit profile, and off", () => {
    expect(parseChildrenCommand("children strata/qwen4")).toEqual({
      kind: "set",
      model: "strata/qwen4",
    });
    expect(parseChildrenCommand("children strata/qwen4 quick")).toEqual({
      kind: "set",
      model: "strata/qwen4",
      profile: "quick",
    });
    expect(parseChildrenCommand("children strata/qwen4 off")).toEqual({
      kind: "set",
      model: "strata/qwen4",
      profile: null,
    });
    expect(parseChildrenCommand("children OFF")).toEqual({ kind: "clear" });
    expect(parseChildrenCommand("children status")).toEqual({ kind: "status" });
    expect(parseChildrenCommand("children Strata/Qwen4 Quick")).toEqual({
      kind: "set",
      model: "Strata/Qwen4",
      profile: "Quick",
    });
  });

  it("rejects invalid forms", () => {
    expect(parseChildrenCommand("children qwen4").kind).toBe("error");
    expect(parseChildrenCommand("children").kind).toBe("error");
    expect(parseChildrenCommand("children a/b extra extra").kind).toBe("error");
    expect(parseChildrenCommand("children a/b bad/name").kind).toBe("error");
  });
});

describe("child defaults resolution", () => {
  it("normalizes persisted defaults and rejects malformed ones", () => {
    expect(normalizeChildDefaults({ model: "a/b", profile: "quick" })).toEqual({
      model: "a/b",
      profile: "quick",
    });
    expect(normalizeChildDefaults({ model: "a/b", profile: null })).toEqual({
      model: "a/b",
      profile: null,
    });
    expect(normalizeChildDefaults({ model: "a/b" })).toEqual({ model: "a/b" });
    expect(normalizeChildDefaults({ model: "no-slash" })).toBeUndefined();
    expect(normalizeChildDefaults({ model: "a/b", profile: " " })).toBeUndefined();
  });

  it("resolves model: override > session defaults > config > inherit", () => {
    const config = mergeOrchestratorConfig(DEFAULT_CONFIG, { model: "inherit" });
    const defaults = { model: "strata/qwen4", profile: "quick" };
    expect(resolveChildModel(config, defaults, undefined, { provider: "p", id: "m" })).toBe(
      "strata/qwen4",
    );
    expect(resolveChildModel(config, defaults, "other/model", { provider: "p", id: "m" })).toBe(
      "other/model",
    );
    expect(resolveChildModel(config, undefined, undefined, { provider: "p", id: "m" })).toBe("p/m");
    expect(resolveChildModel(mergeOrchestratorConfig({ model: "cfg/model" }), undefined, undefined)).toBe(
      "cfg/model",
    );
  });

  it("resolves thinking: override > profile > config > inherit", () => {
    const config = mergeOrchestratorConfig(DEFAULT_CONFIG, { thinking: "inherit" });
    expect(resolveChildThinking(config, "xhigh", "low", "medium")).toBe("xhigh");
    expect(resolveChildThinking(config, undefined, "low", "medium")).toBe("low");
    expect(resolveChildThinking(config, undefined, undefined, "medium")).toBe("medium");
    expect(resolveChildThinking(mergeOrchestratorConfig({ thinking: "low" }), undefined, undefined, "medium")).toBe("low");
  });
});

describe("profile resolution", () => {
  const file = normalizeProfilesFile(SAMPLE_FILE);

  it("uses explicit and default profiles, respects off, reports missing", () => {
    expect(resolveProfile(file, "strata/qwen4", "deep")).toEqual({
      profileName: "deep",
      guidelines: "Think carefully.",
      thinkingLevel: "high",
    });
    expect(resolveProfile(file, "strata/qwen4", undefined)).toEqual({
      profileName: "quick",
      guidelines: "Be quick and tight.",
      thinkingLevel: "low",
    });
    expect(resolveProfile(file, "strata/qwen4", null)).toEqual({});
    expect(resolveProfile(file, "other/model", undefined)).toEqual({});
    expect(resolveProfile(file, "strata/qwen4", "nope")).toEqual({
      missing: true,
      profileName: "nope",
      available: ["quick", "deep"],
    });
  });

  it("skips invalid profiles entries", () => {
    const messy = normalizeProfilesFile({
      version: 1,
      models: {
        "a/b": { profiles: { bad: { thinkingLevel: "ultra" }, ok: { guidelines: "OK" } } },
      },
    });
    expect(resolveProfile(messy, "a/b", "ok")).toEqual({ profileName: "ok", guidelines: "OK" });
    expect(resolveProfile(messy, "a/b", "bad").missing).toBe(true);
  });
});

class FakeChild implements ChildHandle {
  readonly childId: string;
  readonly options: ChildAgentOptions;
  status: ChildStatus = "running";
  constructor(options: ChildAgentOptions) {
    this.options = options;
    this.childId = options.childId;
  }
  async start(): Promise<void> {}
  answer(): boolean { return true; }
  async cancel(): Promise<ChildResult> {
    return { childId: this.childId, status: "cancelled", text: "", turns: 0, toolCalls: 0, touchedFiles: [], inputTokens: 0, outputTokens: 0, reasoningTokens: 0, contextTokens: 0, compactions: 0, elapsedMs: 0 };
  }
  async dispose(): Promise<void> {}
  getStatus(): ChildStatus { return this.status; }
  getPendingQuestions(): ChildQuestion[] { return []; }
  getSummary(): ChildSummary { return { childId: this.childId, status: this.status, elapsedMs: 0, turns: 0, toolCalls: 0 }; }
}

describe("manager session child defaults", () => {
  function makeManager() {
    const children: FakeChild[] = [];
    const manager = new SubagentManager({
      cwd: "/tmp",
      projectTrusted: false,
      extensionPath: "/tmp/orchestrator.ts",
      getConfig: async () => mergeOrchestratorConfig(DEFAULT_CONFIG, { model: "inherit", thinking: "inherit" }),
      isSerial: () => undefined,
      createChild: (options) => {
        const child = new FakeChild(options);
        children.push(child);
        return child;
      },
      resolveProfile: async (model, profile) => resolveProfile(normalizeProfilesFile(SAMPLE_FILE), model, profile),
    });
    return { manager, children };
  }

  it("applies session default model, profile thinking, and guidelines", async () => {
    const { manager, children } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      childDefaults: { model: "strata/qwen4", profile: "deep" },
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(children[0].options.model).toBe("strata/qwen4");
    expect(children[0].options.thinking).toBe("high");
    expect(children[0].options.guidelines).toBe("Think carefully.");
    expect(children[0].options.profile).toBe("deep");
    expect(spawned.profile).toBe("deep");
    expect(spawned.model).toBe("strata/qwen4");
  });

  it("per-delegate model override drops session guidelines", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({
      task: "work",
      childDefaults: { model: "strata/qwen4", profile: "deep" },
      model: "other/model",
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(children[0].options.model).toBe("other/model");
    expect(children[0].options.guidelines).toBeUndefined();
  });

  it("inherits the default profile when the model is inherit (no session defaults)", async () => {
    const { manager, children } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      activeModel: { provider: "strata", id: "qwen4" },
      parentThinking: "medium",
    });
    expect(children[0].options.model).toBe("strata/qwen4");
    expect(children[0].options.thinking).toBe("low");
    expect(children[0].options.guidelines).toBe("Be quick and tight.");
    expect(children[0].options.profile).toBe("quick");
    expect(spawned.profile).toBe("quick");
  });

  it("falls back to the inherited model's default profile when a per-delegate inherit overrides session defaults", async () => {
    const { manager, children } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      childDefaults: { model: "other/model", profile: "plain" },
      model: "inherit",
      activeModel: { provider: "strata", id: "qwen4" },
      parentThinking: "medium",
    });
    expect(children[0].options.model).toBe("strata/qwen4");
    expect(children[0].options.guidelines).toBe("Be quick and tight.");
    expect(children[0].options.profile).toBe("quick");
    expect(spawned.profile).toBe("quick");
  });

  it("falls back to the override model's default profile when it differs from session defaults", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({
      task: "work",
      childDefaults: { model: "other/model", profile: "plain" },
      model: "strata/qwen4",
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(children[0].options.model).toBe("strata/qwen4");
    expect(children[0].options.guidelines).toBe("Be quick and tight.");
    expect(children[0].options.profile).toBe("quick");
  });

  it("rejects a missing explicit profile", async () => {
    const { manager } = makeManager();
    await expect(
      manager.spawn({
        task: "work",
        childDefaults: { model: "strata/qwen4", profile: "nope" },
        activeModel: { provider: "p", id: "m" },
      }),
    ).rejects.toThrow(/Child profile "nope" not found/);
  });
});
