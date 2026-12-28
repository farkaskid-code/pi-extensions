import { describe, expect, it } from "vitest";
import {
  DOCS_DISABLED_PLACEHOLDER,
  buildDelegateGuidelines,
  buildChildPrompt,
  buildOrchestratorSystemPromptSection,
  buildReplyGuidelines,
  buildWorkerSystemPromptSection,
  formatManagerEvent,
  formatProgressLine,
  formatRunList,
  formatRunResult,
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
  it("describes the top-level orchestrator contract and serial rules", () => {
    const parallel = buildOrchestratorSystemPromptSection({ serial: false });
    expect(parallel).toContain("You are the user-facing work orchestrator");
    expect(parallel).toContain("do not read files");
    expect(parallel).toContain("only agent that talks to the user");
    expect(parallel).toContain("ask_user");
    expect(parallel).toContain("You may delegate multiple runs concurrently");
    expect(parallel).toContain("Keep dependent work sequential; run independent work in parallel when allowed");
    expect(parallel).toContain("Use recon when the repo or scope is unknown");
    expect(parallel).toContain("Use one run for small/self-contained tasks");
    expect(parallel).toContain("no UI is available");
    expect(parallel).toContain("prefer an independent verification pass");
    expect(parallel).toContain("/orchestrator children <model> [profile]");

    const serial = buildOrchestratorSystemPromptSection({ serial: true });
    expect(serial).toContain("Serial mode is enabled");
    expect(serial).toContain("at most one run active");
    expect(serial).toContain("delegate and reply block");
    expect(serial).toContain("limits concurrency, not the total number of runs");
    expect(serial).not.toContain("run independent work in parallel when allowed");

    const serialLimited = buildOrchestratorSystemPromptSection({
      serial: true,
      maxConcurrency: 2,
    });
    expect(serialLimited).toContain("at most 1 active run at once");
    expect(serialLimited).not.toContain("at most 2 active runs");

    const limited = buildOrchestratorSystemPromptSection({
      serial: false,
      maxConcurrency: 2,
      maxRuns: 8,
    });
    expect(limited).toContain("at most 2 active runs at once");
    expect(limited).toContain("at most 8 runs total");
  });

  it("builds spawn and answer guidelines", () => {
    expect(buildDelegateGuidelines().join(" ")).toContain(
      "do not do the work yourself",
    );
    expect(buildDelegateGuidelines().join(" ")).toContain(
      "Runs cannot delegate further runs",
    );
    expect(buildReplyGuidelines().join(" ")).toContain("ask_user");
  });

  it("describes the worker contract", () => {
    const worker = buildWorkerSystemPromptSection({
      serial: false,
      title: "fix auth",
    });
    expect(worker).toContain("fix auth");
    expect(worker).toContain("cannot delegate further runs");
    expect(worker).toContain("call ask with");
    expect(worker).toContain("## Summary");

    const serial = buildWorkerSystemPromptSection({ serial: true });
    expect(serial).toContain("Serial mode is enabled");
  });

  it("exports a non-empty docs placeholder", () => {
    expect(DOCS_DISABLED_PLACEHOLDER.length).toBeGreaterThan(0);
  });
});

describe("buildChildPrompt", () => {
  it("includes task, context, files, verify, and constraints", () => {
    const prompt = buildChildPrompt({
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
    expect(prompt).toContain("Do not delegate further runs");
  });
});

describe("formatting", () => {
  it("formats run results with metadata, touched files, and truncation", () => {
    const text = formatRunResult({
      childId: "s1",
      title: "fix tests",
      model: "local/qwen",
      thinking: "high",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1500,
      snap: snapshot({ finalText: "x".repeat(20000) }),
    });
    expect(text).toContain("run=s1 \"fix tests\"");
    expect(text).toContain("qwen · high");
    expect(text).toContain("status=completed");
    expect(text).toContain("Touched files: src/a.ts");
    expect(text).toContain("[truncated]");
  });

  it("shows the human-readable model name and profile, dropping thinking when a profile applies", () => {
    const text = formatRunResult({
      childId: "s1",
      model: "strata/qwen4",
      modelDisplayName: "Qwen 4",
      profile: "quick",
      thinking: "low",
      status: "completed",
      elapsedMs: 12000,
      snap: snapshot({ finalText: "done" }),
    });
    expect(text).toContain("[run: run=s1 · Qwen 4 · quick · status=completed");
    expect(text).not.toContain("low");

    const off = formatRunResult({
      childId: "s2",
      model: "strata/qwen4",
      modelDisplayName: "Qwen 4",
      profile: "off",
      thinking: "low",
      status: "completed",
      elapsedMs: 12000,
      snap: snapshot({ finalText: "done" }),
    });
    expect(off).toContain("[run: run=s2 · Qwen 4 · off · low · status=completed");
  });

  it("formats progress with the display name and profile", () => {
    expect(formatProgressLine("strata/qwen4", "Qwen 4", "quick", 12000, snapshot())).toBe(
      "run (Qwen 4 · quick, 12s · 3 tools): edit src/a.ts",
    );
    expect(formatProgressLine("strata/qwen4", undefined, undefined, 12000, snapshot())).toBe(
      "run (qwen4, 12s · 3 tools): edit src/a.ts",
    );
  });

  it("preserves run reports up to the raised summary limit", () => {
    const report = "x".repeat(12000);
    const text = formatRunResult({
      childId: "s1",
      status: "completed",
      elapsedMs: 1000,
      snap: snapshot({ finalText: report }),
    });
    expect(text).toContain(report);
    expect(text).not.toContain("[truncated]");
  });

  it("adds a fallback when a completed child has no final text", () => {
    const text = formatRunResult({
      childId: "s3",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1000,
      snap: snapshot({ finalText: "", lastTool: "bash: npm test" }),
    });
    expect(text).toContain("Run completed without a final text summary.");
    expect(text).toContain("Last activity: bash: npm test");
  });

  it("formats question events with answer instructions", () => {
    const text = formatManagerEvent({
      type: "question",
      childId: "s2",
      title: "auth",
      question: {
        id: "q1",
        question: "Which database?",
        context: "Need a decision",
        options: ["Postgres", "SQLite"],
      },
    });
    expect(text).toContain("run s2 \"auth\"");
    expect(text).toContain("Which database?");
    expect(text).toContain("1. Postgres");
    expect(text).toContain("reply({ runId:");
    expect(text).toContain("ask_user");
  });

  it("formats spawned, needs_answer, timeout_wait, and idle events", () => {
    expect(
      formatManagerEvent({ type: "spawned", childId: "s1", title: "t" }),
    ).toContain("Started run s1");
    expect(
      formatManagerEvent({
        type: "needs_answer",
        children: [
          {
            childId: "s1",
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
            childId: "s1",
            status: "running",
            elapsedMs: 1000,
            turns: 1,
            toolCalls: 2,
          },
        ],
      }),
    ).toContain("Timed out waiting");
    expect(formatManagerEvent({ type: "idle" })).toBe("No active runs.");
  });

  it("formats run lists and empty lists", () => {
    expect(formatRunList([])).toBe("No active runs.");
    expect(formatRunList([], "No runs.")).toBe("No runs.");
    const text = formatRunList([
      {
        childId: "s1",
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
