import { describe, expect, it } from "vitest";
import {
  DOCS_DISABLED_PLACEHOLDER,
  buildAnswerSubagentGuidelines,
  buildChildPrompt,
  buildOrchestratorSystemPromptSection,
  buildSpawnSubagentGuidelines,
  buildWorkerSystemPromptSection,
  formatChildResult,
  formatManagerEvent,
  formatSubagentList,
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
    expect(parallel).toContain("You may run multiple subagents concurrently");
    expect(parallel).toContain("Spawn independent subtasks in parallel");
    expect(parallel).toContain("Do not spawn a separate recon subagent solely to read a spec file");
    expect(parallel).toContain("Avoid over-delegation");
    expect(parallel).toContain("no UI is available");
    expect(parallel).toContain("consider an independent verification pass");

    const serial = buildOrchestratorSystemPromptSection({ serial: true });
    expect(serial).toContain("Serial mode is enabled");
    expect(serial).toContain("at most one subagent active");
    expect(serial).toContain("spawn_subagent and answer_subagent block");
    expect(serial).toContain("Work depth-first and spawn one subagent at a time");
    expect(serial).toContain("limits concurrency, not the total number of subagents");
    expect(serial).not.toContain("Spawn independent subtasks in parallel immediately");

    const serialLimited = buildOrchestratorSystemPromptSection({
      serial: true,
      maxConcurrency: 2,
    });
    expect(serialLimited).toContain("at most 1 active subagent at once");
    expect(serialLimited).not.toContain("at most 2 active subagents");

    const limited = buildOrchestratorSystemPromptSection({
      serial: false,
      maxConcurrency: 2,
      maxChildren: 8,
    });
    expect(limited).toContain("at most 2 active subagents at once");
    expect(limited).toContain("at most 8 subagents total");
  });

  it("builds spawn and answer guidelines", () => {
    expect(buildSpawnSubagentGuidelines().join(" ")).toContain(
      "do not do the work yourself",
    );
    expect(buildSpawnSubagentGuidelines().join(" ")).toContain(
      "Workers cannot spawn further subagents",
    );
    expect(buildAnswerSubagentGuidelines().join(" ")).toContain("ask_user");
  });

  it("describes the worker contract", () => {
    const worker = buildWorkerSystemPromptSection({
      serial: false,
      title: "fix auth",
    });
    expect(worker).toContain("fix auth");
    expect(worker).toContain("cannot spawn further subagents");
    expect(worker).toContain("ask_parent");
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
    expect(prompt).toContain("ask_parent");
    expect(prompt).toContain("Do not spawn subagents");
  });
});

describe("formatting", () => {
  it("formats child results with metadata, touched files, and truncation", () => {
    const text = formatChildResult({
      childId: "s1",
      title: "fix tests",
      model: "local/qwen",
      thinking: "high",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1500,
      snap: snapshot({ finalText: "x".repeat(20000) }),
    });
    expect(text).toContain("child=s1 \"fix tests\"");
    expect(text).toContain("model=local/qwen");
    expect(text).toContain("status=completed");
    expect(text).toContain("Touched files: src/a.ts");
    expect(text).toContain("[truncated]");
  });

  it("preserves child reports up to the raised summary limit", () => {
    const report = "x".repeat(12000);
    const text = formatChildResult({
      childId: "s1",
      status: "completed",
      elapsedMs: 1000,
      snap: snapshot({ finalText: report }),
    });
    expect(text).toContain(report);
    expect(text).not.toContain("[truncated]");
  });

  it("adds a fallback when a completed child has no final text", () => {
    const text = formatChildResult({
      childId: "s3",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1000,
      snap: snapshot({ finalText: "", lastTool: "bash: npm test" }),
    });
    expect(text).toContain("Subagent completed without a final text summary.");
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
    expect(text).toContain("subagent s2 \"auth\"");
    expect(text).toContain("Which database?");
    expect(text).toContain("1. Postgres");
    expect(text).toContain("answer_subagent");
    expect(text).toContain("ask_user");
  });

  it("formats spawned, needs_answer, timeout_wait, and idle events", () => {
    expect(
      formatManagerEvent({ type: "spawned", childId: "s1", title: "t" }),
    ).toContain("Started subagent s1");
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
    expect(formatManagerEvent({ type: "idle" })).toBe("No active subagents.");
  });

  it("formats subagent lists and empty lists", () => {
    expect(formatSubagentList([])).toBe("No active subagents.");
    expect(formatSubagentList([], "No subagents.")).toBe("No subagents.");
    const text = formatSubagentList([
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
