import { describe, expect, it } from "vitest";
import type { ChildAgentOptions } from "../extensions/orchestrator/src/lib/child.ts";
import type { WorkerSnapshot } from "../extensions/orchestrator/src/lib/events.ts";
import {
  DEFAULT_CONFIG,
  mergeOrchestratorConfig,
  type OrchestratorConfig,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  SubagentManager,
  type ChildHandle,
  type ManagerOptions,
} from "../extensions/orchestrator/src/lib/manager.ts";
import type {
  ChildQuestion,
  ChildResult,
  ChildStatus,
  ChildSummary,
} from "../extensions/orchestrator/src/lib/types.ts";

class FakeChild implements ChildHandle {
  readonly childId: string;
  readonly options: ChildAgentOptions;
  status: ChildStatus = "running";
  pending: ChildQuestion[] = [];
  delegation: ChildSummary[] | undefined;
  lastCancelReason: string | undefined;
  disposed = false;
  progressCallback: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined;
  private questionCounter = 0;

  constructor(options: ChildAgentOptions) {
    this.options = options;
    this.childId = options.childId;
  }

  async start(): Promise<void> {
    if (this.options.task.includes("fail-start")) {
      throw new Error("simulated start failure");
    }
    if (this.options.task.includes("very-slow-start")) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    } else if (this.options.task.includes("slow-start")) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (this.options.task.includes("ask-on-start")) {
      setTimeout(() => this.ask("What should I do?"), 0);
    }
  }

  answer(questionId: string | undefined, _answer: string): boolean {
    const id = questionId ?? this.pending[0]?.id;
    if (!id) return false;
    const idx = this.pending.findIndex((q) => q.id === id);
    if (idx === -1) return false;
    this.pending.splice(idx, 1);
    if (this.pending.length === 0) this.status = "running";
    return true;
  }

  async cancel(reason?: string): Promise<ChildResult> {
    this.lastCancelReason = reason;
    this.status = "cancelled";
    return this.result("cancelled", "cancelled");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.status === "running" || this.status === "waiting_for_answer") {
      this.status = "cancelled";
    }
  }

  setProgressCallback(
    callback: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined,
  ): void {
    this.progressCallback = callback;
  }

  getStatus(): ChildStatus {
    return this.status;
  }

  getPendingQuestions(): ChildQuestion[] {
    return [...this.pending];
  }

  getSummary(): ChildSummary {
    return {
      childId: this.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      status: this.status,
      elapsedMs: 1000,
      turns: 1,
      toolCalls: 2,
      ...(this.pending[0] ? { pendingQuestion: this.pending[0].question } : {}),
      ...(this.delegation ? { delegation: this.delegation } : {}),
    };
  }

  ask(question: string): void {
    const q: ChildQuestion = {
      id: `q${++this.questionCounter}`,
      question,
    };
    this.pending.push(q);
    this.status = "waiting_for_answer";
    this.options.onEvent({
      type: "question",
      childId: this.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      question: q,
    });
  }

  complete(text = "done"): void {
    this.status = "completed";
    this.options.onEvent({
      type: "completed",
      childId: this.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      result: this.result("completed", text),
    });
  }

  private result(status: ChildStatus, text: string): ChildResult {
    return {
      childId: this.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      status,
      text,
      turns: 1,
      toolCalls: 2,
      touchedFiles: [],
      inputTokens: 10,
      outputTokens: 5,
      elapsedMs: 1000,
      ...(this.delegation ? { delegation: this.delegation } : {}),
    };
  }
}

function makeManager(
  configOverrides: Partial<OrchestratorConfig> = {},
  serial = false,
  extra: Partial<ManagerOptions> = {},
): { manager: SubagentManager; children: FakeChild[] } {
  const children: FakeChild[] = [];
  const config = mergeOrchestratorConfig(DEFAULT_CONFIG, configOverrides);
  const manager = new SubagentManager({
    cwd: "/tmp",
    projectTrusted: false,
    extensionPath: "/tmp/orchestrator.ts",
    getConfig: async () => config,
    isSerial: () => (serial ? true : undefined),
    createChild: (options) => {
      const child = new FakeChild(options);
      children.push(child);
      return child;
    },
    ...extra,
  });
  return { manager, children };
}

describe("SubagentManager", () => {
  it("spawns, receives a question, answers it, and receives completion", async () => {
    const { manager, children } = makeManager();
    const spawned = await manager.spawn({ task: "do work", depth: 1, title: "work" });
    expect(spawned.childId).toBe("s1");
    expect(spawned.event).toBeUndefined();
    expect(manager.list()).toHaveLength(1);

    const child = children[0];
    child.ask("Which option?");
    const questionEvent = await manager.waitForEvent();
    expect(questionEvent.type).toBe("question");
    if (questionEvent.type === "question") {
      expect(questionEvent.question.question).toBe("Which option?");
    }

    const needs = await manager.waitForEvent();
    expect(needs.type).toBe("needs_answer");

    const answered = await manager.answer("s1", "Option A");
    expect(answered.childId).toBe("s1");
    expect(child.getStatus()).toBe("running");

    child.complete("all done");
    const completed = await manager.waitForEvent();
    expect(completed.type).toBe("completed");
    if (completed.type === "completed") {
      expect(completed.result.text).toBe("all done");
    }
    expect(manager.list()).toHaveLength(0);
  });

  it("returns idle when there are no active children", async () => {
    const { manager } = makeManager();
    expect(await manager.waitForEvent()).toEqual({ type: "idle" });
  });

  it("enforces maxConcurrency in non-serial mode", async () => {
    const { manager } = makeManager({ maxConcurrency: 1 });
    await manager.spawn({ task: "one", depth: 1 });
    await expect(manager.spawn({ task: "two", depth: 1 })).rejects.toThrow(
      /Concurrency limit reached/,
    );
  });

  it("serial mode blocks spawn until the first yield and rejects a second active child", async () => {
    const { manager, children } = makeManager({ serial: true }, true);
    const spawned = await manager.spawn({ task: "ask-on-start", depth: 1 });
    expect(spawned.event?.type).toBe("question");
    expect(children[0].getStatus()).toBe("waiting_for_answer");

    await expect(manager.spawn({ task: "second", depth: 1 })).rejects.toThrow(
      /Serial mode: active subagent/,
    );

    await manager.answer("s1", "answer");
    expect(children[0].getStatus()).toBe("running");
  });

  it("serial answer wait returns the next question or completion", async () => {
    const { manager, children } = makeManager({ serial: true }, true);
    await manager.spawn({ task: "ask-on-start", depth: 1 });
    const child = children[0];
    const answerPromise = manager.answer("s1", "first", { wait: true });
    setTimeout(() => child.complete("finished"), 0);
    const result = await answerPromise;
    expect(result.event?.type).toBe("completed");
  });

  it("enforces maxChildren and maxDepth", async () => {
    const { manager } = makeManager({ maxChildren: 1, maxDepth: 2 });
    await manager.spawn({ task: "one", depth: 1 });
    await expect(manager.spawn({ task: "two", depth: 1 })).rejects.toThrow(
      /Subagent limit reached/,
    );
    await expect(manager.spawn({ task: "deep", depth: 3 })).rejects.toThrow(
      /exceeds maxDepth/,
    );
  });

  it("cancels a child and removes it from the registry", async () => {
    const { manager } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    const result = await manager.cancel("s1");
    expect(result.status).toBe("cancelled");
    expect(manager.list()).toHaveLength(0);
  });

  it("reports completed children as not active when cancelling", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    children[0].complete("done");
    await manager.waitForEvent();
    await expect(manager.cancel("s1")).rejects.toThrow(/not active/);
  });

  it("rejects answers for unknown children or children without pending questions", async () => {
    const { manager } = makeManager();
    await expect(manager.answer("nope", "x")).rejects.toThrow(/Unknown subagent/);
    await manager.spawn({ task: "work", depth: 1 });
    await expect(manager.answer("s1", "x")).rejects.toThrow(/no pending question/);
  });

  it("waitForEvent timeout returns timeout_wait with active children", async () => {
    const { manager } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    const event = await manager.waitForEvent({ timeoutMs: 10 });
    expect(event.type).toBe("timeout_wait");
  });

  it("generates hierarchical child IDs from idPrefix", async () => {
    const { manager } = makeManager({}, false, { idPrefix: "s1" });
    expect((await manager.spawn({ task: "one", depth: 2 })).childId).toBe("s1.1");
    expect((await manager.spawn({ task: "two", depth: 2 })).childId).toBe("s1.2");
  });

  it("rejects spawn when the shared agent budget is exhausted", async () => {
    const { manager } = makeManager({}, false, {
      reserveBudget: async () => undefined,
    });
    await expect(manager.spawn({ task: "work", depth: 1 })).rejects.toThrow(
      /Total agent budget exhausted/,
    );
  });

  it("passes resolved per-depth model/thinking, childExtensions, and debugDir to children", async () => {
    const { manager, children } = makeManager({
      model: "inherit",
      modelByDepth: { "2": "depth/two" },
      thinkingByDepth: { "2": "low" },
      childExtensions: ["/tmp/guard.ts"],
      debugDir: "/tmp/orch-debug",
    });
    await manager.spawn({
      task: "work",
      depth: 2,
      activeModel: { provider: "p", id: "m" },
      parentThinking: "high",
    });
    expect(children[0].options.model).toBe("depth/two");
    expect(children[0].options.thinking).toBe("low");
    expect(children[0].options.childExtensions).toEqual(["/tmp/guard.ts"]);
    expect(children[0].options.debugDir).toBe("/tmp/orch-debug");
  });

  it("re-fetches a completed child result by childId", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    children[0].complete("done");
    const first = await manager.waitForEvent();
    expect(first.type).toBe("completed");
    const cached = await manager.waitForEvent({ childId: "s1" });
    expect(cached.type).toBe("completed");
    if (cached.type === "completed") {
      expect(cached.result.text).toBe("done");
    }
  });

  it("reports a pending question even while another child is still running", async () => {
    const { manager, children } = makeManager({ maxConcurrency: 2 });
    await manager.spawn({ task: "one", depth: 1 });
    await manager.spawn({ task: "two", depth: 1 });
    children[0].ask("Need input");
    const question = await manager.waitForEvent();
    expect(question.type).toBe("question");
    const needs = await manager.waitForEvent();
    expect(needs.type).toBe("needs_answer");
    if (needs.type === "needs_answer") {
      expect(needs.children.map((c) => c.childId)).toEqual(["s1"]);
    }
  });

  it("passes the cancellation reason to the child", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    await manager.cancel("s1", "no longer needed");
    expect(children[0].lastCancelReason).toBe("no longer needed");
  });

  it("refunds a reserved budget permit when child startup fails", async () => {
    let releasedLease: string | undefined;
    const { manager } = makeManager({}, false, {
      reserveBudget: async () => "lease-1",
      releaseBudget: async (leaseId) => {
        releasedLease = leaseId;
      },
    });
    await expect(manager.spawn({ task: "fail-start", depth: 1 })).rejects.toThrow(
      /simulated start failure/,
    );
    expect(releasedLease).toBe("lease-1");
  });

  it("serializes concurrent spawn calls so limits are not raced", async () => {
    const { manager } = makeManager({ maxConcurrency: 1 });
    const results = await Promise.allSettled([
      manager.spawn({ task: "one", depth: 1 }),
      manager.spawn({ task: "two", depth: 1 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("honors a per-spawn timeout override", async () => {
    const { manager, children } = makeManager({ timeoutMs: 10_000 });
    await manager.spawn({ task: "work", depth: 1, timeoutMs: 12345 });
    expect(children[0].options.timeoutMs).toBe(12345);
  });

  it("keeps completed children and delegation subtrees in listAll", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    const child = children[0];
    child.delegation = [
      {
        childId: "s1.1",
        depth: 2,
        status: "completed",
        elapsedMs: 100,
        turns: 1,
        toolCalls: 1,
      },
    ];
    expect(manager.listAll()[0].delegation?.[0].childId).toBe("s1.1");
    child.complete("done");
    await manager.waitForEvent();
    expect(manager.list()).toHaveLength(0);
    const all = manager.listAll();
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe("completed");
    expect(all[0].delegation?.[0].childId).toBe("s1.1");
  });

  it("aborts a wait when the signal is aborted", async () => {
    const { manager } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    const controller = new AbortController();
    const wait = manager.waitForEvent({ signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(wait).rejects.toThrow(/Wait aborted/);
  });

  it("aborts a spawn queued behind another spawn", async () => {
    const { manager } = makeManager({ maxConcurrency: 2 });
    const first = manager.spawn({ task: "very-slow-start", depth: 1 });
    const controller = new AbortController();
    const second = manager.spawn({
      task: "work",
      depth: 1,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);
    const started = Date.now();
    await expect(second).rejects.toThrow(/Spawn aborted/);
    expect(Date.now() - started).toBeLessThan(80);
    await first;
  });

  it("aborts a serial spawn and cancels the started child", async () => {
    const { manager, children } = makeManager({ serial: true }, true);
    const controller = new AbortController();
    const spawn = manager.spawn({
      task: "slow-start",
      depth: 1,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);
    await expect(spawn).rejects.toThrow(/Spawn aborted/);
    expect(children[0].getStatus()).toBe("cancelled");
  });

  it("disposes children added by an in-flight spawn during disposeAll", async () => {
    const { manager, children } = makeManager();
    const spawn = manager.spawn({ task: "slow-start", depth: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await manager.disposeAll();
    await expect(spawn).rejects.toThrow(/Manager disposed/);
    expect(children[0].disposed).toBe(true);
  });

  it("notifies onTreeChange for spawn, question, and completion", async () => {
    let changes = 0;
    const { manager, children } = makeManager({}, false, {
      onTreeChange: () => {
        changes++;
      },
    });
    await manager.spawn({ task: "work", depth: 1 });
    children[0].ask("question");
    await manager.waitForEvent();
    children[0].complete("done");
    await manager.waitForEvent();
    expect(changes).toBeGreaterThanOrEqual(3);
  });

  it("scopes progress callbacks to serial waits", async () => {
    const parallel = makeManager();
    await parallel.manager.spawn({
      task: "work",
      depth: 1,
      onProgress: () => {},
    });
    expect(parallel.children[0].progressCallback).toBeUndefined();

    const serial = makeManager({ serial: true }, true);
    const spawned = await serial.manager.spawn({
      task: "ask-on-start",
      depth: 1,
      onProgress: () => {},
    });
    expect(spawned.event?.type).toBe("question");
    expect(serial.children[0].progressCallback).toBeUndefined();
  });

  it("allocates default context budgets across server slots and caps concurrency", async () => {
    let leaseCounter = 0;
    const released: string[] = [];
    const { manager, children } = makeManager(
      {
        maxConcurrency: 4,
        contextBudgetTotal: 128000,
        contextBudgetReserve: 16000,
        serverContextSlots: 2,
      },
      false,
      {
        reserveContextBudget: async () => `ctx-${++leaseCounter}`,
        releaseContextBudget: async (leaseId) => {
          released.push(leaseId);
        },
        resolveModelContextWindow: () => 128000,
      },
    );
    const first = await manager.spawn({
      task: "one",
      depth: 1,
      activeModel: { provider: "p", id: "m" },
    });
    const second = await manager.spawn({
      task: "two",
      depth: 1,
      activeModel: { provider: "p", id: "m" },
    });
    expect(children[0].options.contextBudget).toBe(56000);
    expect(children[1].options.contextBudget).toBe(56000);
    expect(children[0].options.modelContextWindow).toBe(128000);
    expect(children[0].options.modelKey).toBe("p/m");
    await expect(manager.spawn({ task: "three", depth: 1 })).rejects.toThrow(
      /Concurrency limit reached \(2/,
    );
    await manager.cancel(first.childId);
    await manager.cancel(second.childId);
    expect(released).toEqual(["ctx-1", "ctx-2"]);
  });

  it("honors explicit contextBudget and rejects budgets over the child pool", async () => {
    const { manager, children } = makeManager(
      {
        maxConcurrency: 2,
        contextBudgetTotal: 128000,
        contextBudgetReserve: 16000,
        serverContextSlots: 2,
      },
      false,
      {
        reserveContextBudget: async () => "ctx",
        releaseContextBudget: async () => {},
        resolveModelContextWindow: () => 128000,
      },
    );
    const first = await manager.spawn({ task: "one", depth: 1, contextBudget: 40000 });
    expect(children[0].options.contextBudget).toBe(40000);
    await expect(
      manager.spawn({ task: "two", depth: 1, contextBudget: 120000 }),
    ).rejects.toThrow(/exceeds child context pool/);
    await manager.cancel(first.childId);
  });

  it("rejects spawn when the context budget is exhausted", async () => {
    const { manager } = makeManager(
      {
        maxConcurrency: 2,
        contextBudgetTotal: 128000,
        contextBudgetReserve: 16000,
        serverContextSlots: 2,
      },
      false,
      {
        reserveContextBudget: async () => undefined,
        releaseContextBudget: async () => {},
        resolveModelContextWindow: () => 128000,
      },
    );
    await expect(manager.spawn({ task: "one", depth: 1 })).rejects.toThrow(
      /Context budget exhausted/,
    );
  });

  it("fails fast when a context budget is requested but the model window is unknown", async () => {
    const { manager } = makeManager(
      {
        maxConcurrency: 2,
        contextBudgetTotal: 128000,
        contextBudgetReserve: 16000,
        serverContextSlots: 2,
      },
      false,
      {
        reserveContextBudget: async () => "ctx",
        releaseContextBudget: async () => {},
        resolveModelContextWindow: () => undefined,
      },
    );
    await expect(manager.spawn({ task: "one", depth: 1 })).rejects.toThrow(
      /Cannot resolve context window/,
    );
  });

  it("releases context leases on completion, cancel, and startup failure", async () => {
    let leaseCounter = 0;
    const released: string[] = [];
    const { manager, children } = makeManager(
      {
        maxConcurrency: 2,
        contextBudgetTotal: 128000,
        contextBudgetReserve: 16000,
        serverContextSlots: 2,
      },
      false,
      {
        reserveContextBudget: async () => `ctx-${++leaseCounter}`,
        releaseContextBudget: async (leaseId) => {
          released.push(leaseId);
        },
        resolveModelContextWindow: () => 128000,
      },
    );
    await manager.spawn({ task: "one", depth: 1 });
    children[0].complete("done");
    await manager.waitForEvent();
    expect(released).toContain("ctx-1");

    await manager.spawn({ task: "two", depth: 1 });
    await manager.cancel("s2");
    expect(released).toContain("ctx-2");

    await expect(manager.spawn({ task: "fail-start", depth: 1 })).rejects.toThrow(
      /simulated start failure/,
    );
    expect(released).toContain("ctx-3");
  });

  it("reports completed children as not active when answering", async () => {
    const { manager, children } = makeManager();
    await manager.spawn({ task: "work", depth: 1 });
    children[0].complete("done");
    await manager.waitForEvent();
    await expect(manager.answer("s1", "late")).rejects.toThrow(/not active/);
  });
});
