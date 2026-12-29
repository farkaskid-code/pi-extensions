import { describe, expect, it } from "vitest";
import {
  DOCS_DISABLED_PLACEHOLDER,
  buildDelegateGuidelines,
  buildWorkerPrompt,
  buildOrchestratorSystemPromptSection,
  buildReplyGuidelines,
  buildWorkerSystemPromptSection,
  formatManagerEvent,
  formatProgressLine,
  formatWorkerList,
  formatWorkerResult,
} from "../extensions/orchestrator/src/lib/prompt.ts";
import type { WorkerSnapshot } from "../extensions/orchestrator/src/lib/events.ts";

function snapshot(overrides: Partial<WorkerSnapshot> = {}): WorkerSnapshot {
  return {
    turns: 2,
    toolCalls: 3,
    lastTool: "edit src/a.ts",
    touchedFiles: ["src/a.ts"],
    inputTokens: 100,
    outputTokens: 50,
    reasoningTokens: 10,
    contextTokens: 100,
    compactions: 0,
    finalText: "## Summary\nDone.",
    ...overrides,
  };
}

describe("system prompt sections", () => {
  it("describes delegation as a terse, high-level capability", () => {
    const parallel = buildOrchestratorSystemPromptSection({ serial: false, maxConcurrency: 2 });
    expect(parallel).toContain("Orchestration is on.");
    expect(parallel).toContain("Treat a non-trivial goal as a set of isolated tasks.");
    expect(parallel).toContain("Delegate isolated tasks to workers in fresh contexts.");
    expect(parallel).toContain("Keep planning, decisions, and integration here.");
    expect(parallel).toContain("Workers cannot delegate further; questions arrive through collect/reply.");
    expect(parallel).toContain("At most 2 workers may be active at once.");
    expect(parallel).not.toContain("do not read files");
    expect(parallel).not.toContain("Never perform the work yourself");
    expect(parallel).not.toContain("runs total");

    const serial = buildOrchestratorSystemPromptSection({ serial: true, maxConcurrency: 2 });
    expect(serial).toContain("One worker at a time; delegate and reply wait until it yields.");
    expect(serial).not.toContain("At most 2 workers");
  });

  it("builds spawn and answer guidelines", () => {
    expect(buildDelegateGuidelines().join(" ")).toContain("self-contained brief");
    expect(buildDelegateGuidelines().join(" ")).toContain("each worker a self-contained brief");
    expect(buildDelegateGuidelines().join(" ")).toContain("cannot delegate further.");
    expect(buildDelegateGuidelines().join(" ")).not.toContain("do not do the work yourself");
    expect(buildReplyGuidelines().join(" ")).toContain("ask_user");
  });

  it("describes the worker contract", () => {
    const worker = buildWorkerSystemPromptSection({
      serial: false,
      title: "fix auth",
    });
    expect(worker).toContain("fix auth");
    expect(worker).toContain("You are a worker");
    expect(worker).toContain("Do the delegated task directly.");
    expect(worker).toContain("Ask when blocked. Return a concise report.");

    const serial = buildWorkerSystemPromptSection({ serial: true });
    expect(serial).toContain("Work depth-first.");
  });

  it("exports a non-empty docs placeholder", () => {
    expect(DOCS_DISABLED_PLACEHOLDER.length).toBeGreaterThan(0);
  });
});

describe("buildWorkerPrompt", () => {
  it("includes task, context, files, verify, and constraints", () => {
    const prompt = buildWorkerPrompt({
      task: "Implement the feature",
      context: "Parent decided to use option B.",
      files: ["src/a.ts", " "],
      verify: "npm run check",
    });
    expect(prompt).toContain("Implement the feature");
    expect(prompt).toContain("Context from parent:\nParent decided to use option B.");
    expect(prompt).toContain("- src/a.ts");
    expect(prompt).not.toContain("-  ");
    expect(prompt).toContain("npm run check");
    expect(prompt).toContain("use ask instead of guessing");
    expect(prompt).toContain("Workers cannot delegate further");
    expect(prompt).toContain("Summary, Changes, Verification");
  });
});

describe("formatting", () => {
  it("formats worker results with metadata, touched files, and truncation", () => {
    const text = formatWorkerResult({
      workerId: "s1",
      title: "fix tests",
      model: "local/qwen",
      thinking: "high",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1500,
      snap: snapshot({ finalText: "x".repeat(20000) }),
    });
    expect(text).toContain("worker=s1 \"fix tests\"");
    expect(text).toContain("qwen · high");
    expect(text).toContain("status=completed");
    expect(text).toContain("Touched files: src/a.ts");
    expect(text).toContain("[truncated]");
  });

  it("shows the human-readable model name and profile, dropping thinking when a profile applies", () => {
    const text = formatWorkerResult({
      workerId: "s1",
      model: "strata/qwen4",
      modelDisplayName: "Qwen 4",
      profile: "quick",
      thinking: "low",
      status: "completed",
      elapsedMs: 12000,
      snap: snapshot({ finalText: "done" }),
    });
    expect(text).toContain("[worker: worker=s1 · Qwen 4 · quick · status=completed");
    expect(text).not.toContain("low");

    const off = formatWorkerResult({
      workerId: "s2",
      model: "strata/qwen4",
      modelDisplayName: "Qwen 4",
      profile: "off",
      thinking: "low",
      status: "completed",
      elapsedMs: 12000,
      snap: snapshot({ finalText: "done" }),
    });
    expect(off).toContain("[worker: worker=s2 · Qwen 4 · off · low · status=completed");
  });

  it("formats progress with the display name and profile", () => {
    expect(formatProgressLine("strata/qwen4", "Qwen 4", "quick", 12000, snapshot())).toBe(
      "worker (Qwen 4 · quick, 12s): edit src/a.ts",
    );
    expect(formatProgressLine("strata/qwen4", undefined, undefined, 12000, snapshot())).toBe(
      "worker (qwen4, 12s): edit src/a.ts",
    );
  });

  it("preserves worker reports up to the raised summary limit", () => {
    const report = "x".repeat(12000);
    const text = formatWorkerResult({
      workerId: "s1",
      status: "completed",
      elapsedMs: 1000,
      snap: snapshot({ finalText: report }),
    });
    expect(text).toContain(report);
    expect(text).not.toContain("[truncated]");
  });

  it("adds a fallback when a completed worker has no final text", () => {
    const text = formatWorkerResult({
      workerId: "s3",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1000,
      snap: snapshot({ finalText: "", lastTool: "bash: npm test" }),
    });
    expect(text).toContain("Worker completed without a final text summary.");
    expect(text).toContain("Last activity: bash: npm test");
  });

  it("formats question events with answer instructions", () => {
    const text = formatManagerEvent({
      type: "question",
      workerId: "s2",
      title: "auth",
      question: {
        id: "q1",
        question: "Which database?",
        context: "Need a decision",
        options: ["Postgres", "SQLite"],
      },
    });
    expect(text).toContain("worker s2 \"auth\"");
    expect(text).toContain("Which database?");
    expect(text).toContain("1. Postgres");
    expect(text).toContain("reply({ runId:");
    expect(text).toContain("ask_user");
  });

  it("formats spawned, needs_answer, timeout_wait, and idle events", () => {
    expect(
      formatManagerEvent({ type: "spawned", workerId: "s1", title: "t" }),
     ).toContain("Started worker s1");
    expect(
      formatManagerEvent({
        type: "needs_answer",
        workers: [
          {
            workerId: "s1",
            status: "waiting_for_answer",
            elapsedMs: 1000,
            turns: 1,
            toolCalls: 2,
            pendingQuestion: "Which?",
          },
        ],
      }),
    ).toContain("waiting for an answer");
    expect(
      formatManagerEvent({
        type: "timeout_wait",
        active: [
          {
            workerId: "s1",
            status: "running",
            elapsedMs: 1000,
            turns: 1,
            toolCalls: 2,
          },
        ],
      }),
    ).toContain("Timed out waiting");
    expect(formatManagerEvent({ type: "idle" })).toBe("No active workers.");
  });

  it("formats worker lists and empty lists", () => {
    expect(formatWorkerList([])).toBe("No active workers.");
    expect(formatWorkerList([], "No workers.")).toBe("No workers.");
    const text = formatWorkerList([
      {
        workerId: "s1",
        title: "work",
        status: "running",
        elapsedMs: 2500,
        turns: 2,
        toolCalls: 4,
        lastTool: "bash: npm test",
      },
    ]);
    expect(text).toContain("s1 \"work\"");
    expect(text).toContain("running");
    expect(text).toContain("bash: npm test");
  });
});
