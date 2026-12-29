import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  mergeOrchestratorConfig,
  normalizeWorkerDefaults,
  resolveWorkerModel,
  resolveWorkerThinking,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  normalizeProfilesFile,
  parseWorkerCommand,
  resolveProfile,
} from "../extensions/orchestrator/src/lib/profiles.ts";
import type { WorkerAgentOptions } from "../extensions/orchestrator/src/lib/worker.ts";
import type { WorkerSnapshot } from "../extensions/orchestrator/src/lib/events.ts";
import { WorkerManager, type WorkerHandle } from "../extensions/orchestrator/src/lib/manager.ts";
import type { WorkerQuestion, WorkerResult, WorkerStatus, WorkerSummary } from "../extensions/orchestrator/src/lib/types.ts";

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

describe("parseWorkerCommand", () => {
  it("parses set with model only, explicit profile, and off", () => {
    expect(parseWorkerCommand("worker strata/qwen4")).toEqual({
      kind: "set",
      model: "strata/qwen4",
    });
    expect(parseWorkerCommand("worker strata/qwen4 quick")).toEqual({
      kind: "set",
      model: "strata/qwen4",
      profile: "quick",
    });
    expect(parseWorkerCommand("worker strata/qwen4 off")).toEqual({
      kind: "set",
      model: "strata/qwen4",
      profile: null,
    });
    expect(parseWorkerCommand("worker OFF")).toEqual({ kind: "clear" });
    expect(parseWorkerCommand("worker status")).toEqual({ kind: "status" });
    expect(parseWorkerCommand("worker Strata/Qwen4 Quick")).toEqual({
      kind: "set",
      model: "Strata/Qwen4",
      profile: "Quick",
    });
  });

  it("accepts the legacy children alias for one release", () => {
    expect(parseWorkerCommand("children strata/qwen4 quick")).toEqual({
      kind: "set",
      model: "strata/qwen4",
      profile: "quick",
    });
    expect(parseWorkerCommand("children off")).toEqual({ kind: "clear" });
    expect(parseWorkerCommand("children status")).toEqual({ kind: "status" });
  });

  it("rejects invalid forms", () => {
    expect(parseWorkerCommand("worker qwen4").kind).toBe("error");
    expect(parseWorkerCommand("workers").kind).toBe("error");
    expect(parseWorkerCommand("worker a/b extra extra").kind).toBe("error");
    expect(parseWorkerCommand("worker a/b bad/name").kind).toBe("error");
    expect(parseWorkerCommand("workers a/b").kind).toBe("error");
  });
});

describe("worker defaults resolution", () => {
  it("normalizes persisted defaults and rejects malformed ones", () => {
    expect(normalizeWorkerDefaults({ model: "a/b", profile: "quick" })).toEqual({
      model: "a/b",
      profile: "quick",
    });
    expect(normalizeWorkerDefaults({ model: "a/b", profile: null })).toEqual({
      model: "a/b",
      profile: null,
    });
    expect(normalizeWorkerDefaults({ model: "a/b" })).toEqual({ model: "a/b" });
    expect(normalizeWorkerDefaults({ model: "no-slash" })).toBeUndefined();
    expect(normalizeWorkerDefaults({ model: "a/b", profile: " " })).toBeUndefined();
  });

  it("resolves model: override > session defaults > config > inherit", () => {
    const config = mergeOrchestratorConfig(DEFAULT_CONFIG, { model: "inherit" });
    const defaults = { model: "strata/qwen4", profile: "quick" };
    expect(resolveWorkerModel(config, defaults, undefined, { provider: "p", id: "m" })).toBe(
      "strata/qwen4",
    );
    expect(resolveWorkerModel(config, defaults, "other/model", { provider: "p", id: "m" })).toBe(
      "other/model",
    );
    expect(resolveWorkerModel(config, undefined, undefined, { provider: "p", id: "m" })).toBe("p/m");
    expect(resolveWorkerModel(mergeOrchestratorConfig({ model: "cfg/model" }), undefined, undefined)).toBe(
      "cfg/model",
    );
  });

  it("resolves thinking: override > profile > config > inherit", () => {
    const config = mergeOrchestratorConfig(DEFAULT_CONFIG, { thinking: "inherit" });
    expect(resolveWorkerThinking(config, "xhigh", "low", "medium")).toBe("xhigh");
    expect(resolveWorkerThinking(config, undefined, "low", "medium")).toBe("low");
    expect(resolveWorkerThinking(config, undefined, undefined, "medium")).toBe("medium");
    expect(resolveWorkerThinking(mergeOrchestratorConfig({ thinking: "low" }), undefined, undefined, "medium")).toBe("low");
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

class FakeWorker implements WorkerHandle {
  readonly workerId: string;
  readonly options: WorkerAgentOptions;
  status: WorkerStatus = "running";
  constructor(options: WorkerAgentOptions) {
    this.options = options;
    this.workerId = options.workerId;
  }
  async start(): Promise<void> {}
  answer(): boolean { return true; }
  async cancel(): Promise<WorkerResult> {
    return { workerId: this.workerId, status: "cancelled", text: "", turns: 0, toolCalls: 0, touchedFiles: [], inputTokens: 0, outputTokens: 0, reasoningTokens: 0, contextTokens: 0, compactions: 0, elapsedMs: 0 };
  }
  async dispose(): Promise<void> {}
  getStatus(): WorkerStatus { return this.status; }
  getPendingQuestions(): WorkerQuestion[] { return []; }
  getSummary(): WorkerSummary { return { workerId: this.workerId, status: this.status, elapsedMs: 0, turns: 0, toolCalls: 0 }; }
}

describe("manager session worker defaults", () => {
  function makeManager() {
    const workers: FakeWorker[] = [];
    const manager = new WorkerManager({
      cwd: "/tmp",
      projectTrusted: false,
      extensionPath: "/tmp/orchestrator.ts",
      getConfig: async () => mergeOrchestratorConfig(DEFAULT_CONFIG, { model: "inherit", thinking: "inherit" }),
      isSerial: () => undefined,
      createWorker: (options) => {
        const worker = new FakeWorker(options);
        workers.push(worker);
        return worker;
      },
      resolveProfile: async (model, profile) => resolveProfile(normalizeProfilesFile(SAMPLE_FILE), model, profile),
    });
    return { manager, workers };
  }

  it("applies session default model, profile thinking, and guidelines", async () => {
    const { manager, workers } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      workerDefaults: { model: "strata/qwen4", profile: "deep" },
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(workers[0].options.model).toBe("strata/qwen4");
    expect(workers[0].options.thinking).toBe("high");
    expect(workers[0].options.guidelines).toBe("Think carefully.");
    expect(workers[0].options.profile).toBe("deep");
    expect(spawned.profile).toBe("deep");
    expect(spawned.model).toBe("strata/qwen4");
  });

  it("per-delegate model override drops session guidelines", async () => {
    const { manager, workers } = makeManager();
    await manager.spawn({
      task: "work",
      workerDefaults: { model: "strata/qwen4", profile: "deep" },
      model: "other/model",
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(workers[0].options.model).toBe("other/model");
    expect(workers[0].options.guidelines).toBeUndefined();
  });

  it("inherits the default profile when the model is inherit (no session defaults)", async () => {
    const { manager, workers } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      activeModel: { provider: "strata", id: "qwen4" },
      parentThinking: "medium",
    });
    expect(workers[0].options.model).toBe("strata/qwen4");
    expect(workers[0].options.thinking).toBe("low");
    expect(workers[0].options.guidelines).toBe("Be quick and tight.");
    expect(workers[0].options.profile).toBe("quick");
    expect(spawned.profile).toBe("quick");
  });

  it("falls back to the inherited model's default profile when a per-delegate inherit overrides session defaults", async () => {
    const { manager, workers } = makeManager();
    const spawned = await manager.spawn({
      task: "work",
      workerDefaults: { model: "other/model", profile: "plain" },
      model: "inherit",
      activeModel: { provider: "strata", id: "qwen4" },
      parentThinking: "medium",
    });
    expect(workers[0].options.model).toBe("strata/qwen4");
    expect(workers[0].options.guidelines).toBe("Be quick and tight.");
    expect(workers[0].options.profile).toBe("quick");
    expect(spawned.profile).toBe("quick");
  });

  it("falls back to the override model's default profile when it differs from session defaults", async () => {
    const { manager, workers } = makeManager();
    await manager.spawn({
      task: "work",
      workerDefaults: { model: "other/model", profile: "plain" },
      model: "strata/qwen4",
      activeModel: { provider: "p", id: "m" },
      parentThinking: "medium",
    });
    expect(workers[0].options.model).toBe("strata/qwen4");
    expect(workers[0].options.guidelines).toBe("Be quick and tight.");
    expect(workers[0].options.profile).toBe("quick");
  });

  it("rejects a missing explicit profile", async () => {
    const { manager } = makeManager();
    await expect(
      manager.spawn({
        task: "work",
        workerDefaults: { model: "strata/qwen4", profile: "nope" },
        activeModel: { provider: "p", id: "m" },
      }),
    ).rejects.toThrow(/Worker profile "nope" not found/);
  });
});
