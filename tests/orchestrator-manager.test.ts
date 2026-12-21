import { describe, expect, it } from "vitest";
import type { ChildAgentOptions } from "../extensions/orchestrator/src/lib/child.ts";
import {
  DEFAULT_CONFIG,
  mergeOrchestratorConfig,
  type OrchestratorConfig,
} from "../extensions/orchestrator/src/lib/config.ts";
import {
  SubagentManager,
  type ChildHandle,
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
  private questionCounter = 0;

  constructor(options: ChildAgentOptions) {
    this.options = options;
    this.childId = options.childId;
  }

  async start(): Promise<void> {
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

  async cancel(_reason?: string): Promise<ChildResult> {
    this.status = "cancelled";
    return this.result("cancelled", "cancelled");
  }

  async dispose(): Promise<void> {
    if (this.status === "running" || this.status === "waiting_for_answer") {
      this.status = "cancelled";
    }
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
    };
  }
}

function makeManager(
  configOverrides: Partial<OrchestratorConfig> = {},
  serial = false,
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
});
