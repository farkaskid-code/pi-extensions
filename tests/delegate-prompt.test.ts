import { describe, expect, it } from "vitest";
import {
  buildWorkerPrompt,
  formatProgressLine,
  formatWorkerResult,
} from "../extensions/delegate/src/lib/prompt.ts";

describe("buildWorkerPrompt", () => {
  it("includes task, target files, verify command, and no-commit constraint", () => {
    const prompt = buildWorkerPrompt({
      task: "Implement foo()",
      files: ["src/foo.ts", "tests/foo.test.ts"],
      verify: "npm run check && npm run test",
    });
    expect(prompt).toContain("Implement foo()");
    expect(prompt).toContain("- src/foo.ts");
    expect(prompt).toContain("- tests/foo.test.ts");
    expect(prompt).toContain("`npm run check && npm run test`");
    expect(prompt).toContain("Do not run git commit");
  });
});

describe("formatProgressLine and formatWorkerResult", () => {
  const baseSnap = {
    turns: 3,
    toolCalls: 4,
    lastTool: "edit src/foo.ts",
    touchedFiles: ["src/foo.ts", "tests/foo.test.ts"],
    inputTokens: 9000,
    outputTokens: 640,
    reasoningTokens: 200,
    finalText: "Implemented foo() and verified tests.",
  };

  it("formats queued and active progress lines", () => {
    expect(formatProgressLine("strata/qwen4-35b", 2000, baseSnap, true)).toBe(
      "delegate (qwen4-35b): queued for worker slot (2s)…",
    );
    expect(formatProgressLine("strata/qwen4-35b", 12400, baseSnap)).toBe(
      "delegate (qwen4-35b, 12s · 4 tools): edit src/foo.ts",
    );
  });

  it("formats successful and failed worker outcomes concisely", () => {
    const ok = formatWorkerResult({
      model: "strata/qwen4-35b",
      thinking: "high",
      exitCode: 0,
      timedOut: false,
      aborted: false,
      elapsedMs: 14200,
      snap: baseSnap,
    });
    expect(ok).toContain("[delegate: worker=strata/qwen4-35b · thinking=high · status=ok · time=14.2s · turns=3 · tools=4 · out=640tok]");
    expect(ok).toContain("Touched files: src/foo.ts, tests/foo.test.ts");
    expect(ok).toContain("Implemented foo() and verified tests.");

    const failed = formatWorkerResult({
      model: "strata/qwen4-35b",
      thinking: "high",
      exitCode: 1,
      timedOut: false,
      aborted: false,
      elapsedMs: 1200,
      snap: { ...baseSnap, finalText: "", touchedFiles: [], outputTokens: 0 },
      stderr: "connect ECONNREFUSED",
    });
    expect(failed).toContain("status=failed (exit 1)");
    expect(failed).toContain("connect ECONNREFUSED");
  });
});
