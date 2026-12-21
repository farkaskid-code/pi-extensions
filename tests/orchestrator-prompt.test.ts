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
    expect(parallel).toContain("Spawn independent layer leads or subtasks in parallel");
    expect(parallel).toContain("Do not spawn a separate recon subagent solely to read a spec file");
    expect(parallel).toContain("Avoid over-delegation");
    expect(parallel).toContain("no UI is available");

    const serial = buildOrchestratorSystemPromptSection({ serial: true });
    expect(serial).toContain("Serial mode is enabled");
    expect(serial).toContain("at most one subagent active");
    expect(serial).toContain("spawn_subagent and answer_subagent block");

    const limited = buildOrchestratorSystemPromptSection({
      serial: false,
      maxConcurrency: 2,
      maxTotalAgents: 16,
    });
    expect(limited).toContain("at most 2 active subagents at once");
    expect(limited).toContain("total budget of 16 spawned subagents");

    const budgeted = buildOrchestratorSystemPromptSection({
      serial: false,
      maxConcurrency: 2,
      contextBudgetTotal: 128000,
      contextBudgetReserve: 16000,
      serverContextSlots: 2,
      childContextPool: 112000,
      defaultChildContextBudget: 56000,
    });
    expect(budgeted).toContain("Context budget: 128000 tokens total across 2 server slots");
    expect(budgeted).toContain("112000 available to children");
    expect(budgeted).toContain("Default child context budget is 56000 tokens");
  });

  it("builds role-specific spawn and answer guidelines", () => {
    expect(buildSpawnSubagentGuidelines("orchestrator").join(" ")).toContain(
      "do not do the work yourself",
    );
    expect(buildSpawnSubagentGuidelines("worker").join(" ")).toContain(
      "do small work directly",
    );
    expect(buildSpawnSubagentGuidelines("worker").join(" ")).not.toContain(
      "do not do the work yourself",
    );
    expect(buildAnswerSubagentGuidelines("orchestrator").join(" ")).toContain("ask_user");
    expect(buildAnswerSubagentGuidelines("worker").join(" ")).toContain("ask_parent");
  });

  it("describes worker delegation and leaf behavior", () => {
    const worker = buildWorkerSystemPromptSection({
      depth: 1,
      maxDepth: 3,
      serial: false,
      title: "fix auth",
    });
    expect(worker).toContain("depth 1 of max depth 3");
    expect(worker).toContain("fix auth");
    expect(worker).toContain("You may spawn subagents");
    expect(worker).toContain("Spawn independent subtasks in parallel");
    expect(worker).toContain("Do not spawn a subagent for a single small file");
    expect(worker).toContain("ask_parent");

    const leaf = buildWorkerSystemPromptSection({ depth: 3, maxDepth: 3, serial: true });
    expect(leaf).toContain("maximum depth");
    expect(leaf).toContain("cannot spawn subagents");
    expect(leaf).toContain("Serial mode is enabled");
  });

  it("exports a non-empty docs placeholder", () => {
    expect(DOCS_DISABLED_PLACEHOLDER.length).toBeGreaterThan(0);
  });
});

describe("buildChildPrompt", () => {
  it("includes task, context, files, verify, and depth-appropriate constraints", () => {
    const prompt = buildChildPrompt({
      task: "Implement the feature",
      context: "Parent decided to use option B.",
      files: ["src/a.ts", " "],
      verify: "npm run check",
      depth: 1,
      maxDepth: 3,
    });
    expect(prompt).toContain("Implement the feature");
    expect(prompt).toContain("Context from parent:\nParent decided to use option B.");
    expect(prompt).toContain("- src/a.ts");
    expect(prompt).not.toContain("-  ");
    expect(prompt).toContain("npm run check");
    expect(prompt).toContain("You may spawn subagents");
    expect(prompt).toContain("ask_parent");
  });

  it("tells leaf workers not to spawn subagents", () => {
    const prompt = buildChildPrompt({ task: "Do it", depth: 3, maxDepth: 3 });
    expect(prompt).toContain("maximum depth");
    expect(prompt).toContain("without spawning subagents");
  });
});

describe("formatting", () => {
  it("formats child results with metadata, touched files, and truncation", () => {
    const text = formatChildResult({
      childId: "s1",
      title: "fix tests",
      depth: 2,
      model: "local/qwen",
      thinking: "high",
      status: "completed",
      exitCode: 0,
      elapsedMs: 1500,
      snap: snapshot({ finalText: "x".repeat(9000) }),
    });
    expect(text).toContain("child=s1 \"fix tests\"");
    expect(text).toContain("depth=2");
    expect(text).toContain("model=local/qwen");
    expect(text).toContain("status=completed");
    expect(text).toContain("Touched files: src/a.ts");
    expect(text).toContain("[truncated]");
  });

  it("adds a fallback when a completed child has no final text", () => {
    const text = formatChildResult({
      childId: "s3",
      depth: 1,
      status: "completed",
      exitCode: 0,
      elapsedMs: 1000,
      snap: snapshot({ finalText: "", lastTool: "bash: npm test" }),
    });
    expect(text).toContain("Subagent completed without a final text summary.");
    expect(text).toContain("Last activity: bash: npm test");
  });

  it("includes delegation subtrees in child results", () => {
    const text = formatChildResult({
      childId: "s1",
      depth: 1,
      status: "completed",
      elapsedMs: 1000,
      snap: snapshot({ finalText: "done" }),
      delegation: [
        {
          childId: "s1.1",
          title: "worker",
          depth: 2,
          status: "completed",
          elapsedMs: 500,
          turns: 1,
          toolCalls: 2,
          delegation: [
            {
              childId: "s1.1.1",
              depth: 3,
              status: "completed",
              elapsedMs: 100,
              turns: 1,
              toolCalls: 1,
            },
          ],
        },
      ],
    });
    expect(text).toContain("Delegation:");
    expect(text).toContain("- s1.1 \"worker\" · depth=2 · completed");
    expect(text).toContain("  - s1.1.1 · depth=3 · completed");
  });

  it("formats question events with answer instructions", () => {
    const text = formatManagerEvent({
      type: "question",
      childId: "s2",
      title: "auth",
      depth: 1,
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
      formatManagerEvent({ type: "spawned", childId: "s1", title: "t", depth: 1 }),
    ).toContain("Started subagent s1");
    expect(
      formatManagerEvent({
        type: "needs_answer",
        children: [
          {
            childId: "s1",
            depth: 1,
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
            depth: 1,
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
    const text = formatSubagentList([
      {
        childId: "s1",
        title: "work",
        depth: 1,
        status: "running",
        elapsedMs: 2500,
        turns: 2,
        toolCalls: 4,
        lastTool: "bash: npm test",
      },
    ]);
    expect(text).toContain("s1 \"work\"");
    expect(text).toContain("depth=1");
    expect(text).toContain("running");
    expect(text).toContain("bash: npm test");
  });

  it("formats recursive subagent trees when requested", () => {
    const children = [
      {
        childId: "s1",
        title: "lead",
        depth: 1,
        status: "completed" as const,
        elapsedMs: 1000,
        turns: 1,
        toolCalls: 2,
        delegation: [
          {
            childId: "s1.1",
            title: "worker",
            depth: 2,
            status: "completed" as const,
            elapsedMs: 500,
            turns: 1,
            toolCalls: 1,
          },
        ],
      },
    ];
    expect(formatSubagentList(children)).not.toContain("s1.1");
    const recursive = formatSubagentList(children, { recursive: true });
    expect(recursive).toContain("s1 \"lead\"");
    expect(recursive).toContain("  - s1.1 \"worker\"");
  });
});
