import { describe, expect, it } from "vitest";
import { WorkerEventStream } from "../extensions/orchestrator/src/lib/events.ts";
import { MAX_TOUCHED_FILES } from "../extensions/orchestrator/src/lib/limits.ts";

describe("orchestrator WorkerEventStream", () => {
  it("counts successful compactions and keeps the last compaction's token sizes", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      JSON.stringify({
        type: "compaction_end",
        reason: "threshold",
        aborted: false,
        result: { tokensBefore: 45000, estimatedTokensAfter: 12000 },
      }) + "\n",
    );
    expect(stream.snapshot().compactions).toBe(1);
    expect(stream.snapshot().lastCompaction).toEqual({
      reason: "threshold",
      tokensBefore: 45000,
      tokensAfter: 12000,
    });
    stream.feed(
      JSON.stringify({
        type: "compaction_end",
        reason: "overflow",
        aborted: true,
        result: { tokensBefore: 90000, estimatedTokensAfter: 30000 },
      }) + "\n",
    );
    expect(stream.snapshot().compactions).toBe(1);
    expect(stream.snapshot().lastCompaction).toEqual({
      reason: "threshold",
      tokensBefore: 45000,
      tokensAfter: 12000,
    });
    // An unflagged compaction_end must not count as success.
    stream.feed(
      JSON.stringify({
        type: "compaction_end",
        reason: "unflagged",
        result: { tokensBefore: 1000, estimatedTokensAfter: 500 },
      }) + "\n",
    );
    expect(stream.snapshot().compactions).toBe(1);
    // A tokenless success clears the previous compaction's token sizes.
    stream.feed(JSON.stringify({ type: "compaction_end", reason: "manual", aborted: false }) + "\n");
    expect(stream.snapshot().compactions).toBe(2);
    expect(stream.snapshot().lastCompaction).toBeUndefined();
  });

  it("tracks contextTokens as the most recent prompt size (input + cacheRead + cacheWrite)", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 1000, cacheRead: 2000, cacheWrite: 500, output: 100, reasoning: 10 },
          content: [{ type: "text", text: "First." }],
        },
      }) + "\n",
    );
    expect(stream.snapshot().contextTokens).toBe(3500);
    stream.feed(
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 1200, cacheRead: 800, output: 50 },
          content: [{ type: "text", text: "Second." }],
        },
      }) + "\n",
    );
    expect(stream.snapshot().contextTokens).toBe(2000);
  });

  it("preserves long bash commands in lastTool without clipping", () => {
    const stream = new WorkerEventStream();
    const command = "npm run test -- tests/orchestrator-events.test.ts --reporter verbose && npm run check";
    stream.feed(
      JSON.stringify({ type: "tool_execution_start", toolName: "bash", args: { command } }) + "\n",
    );
    expect(stream.snapshot().lastTool).toBe(`bash: ${command}`);
  });
  it("parses chunked JSONL events, tracks touched files, usage, and final text", () => {
    const stream = new WorkerEventStream();
    const lines = [
      JSON.stringify({ type: "tool_execution_start", toolName: "read", args: { path: "src/a.ts" } }),
      JSON.stringify({ type: "tool_execution_start", toolName: "edit", args: { path: "src/a.ts" } }),
      JSON.stringify({ type: "tool_execution_start", toolName: "write", args: { path: "tests/a.test.ts" } }),
      JSON.stringify({ type: "tool_execution_start", toolName: "edit", args: { path: "src/a.ts" } }),
      JSON.stringify({
        type: "tool_execution_start",
        toolName: "bash",
        args: { command: "npm run check && npm run test" },
      }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 1000, cacheRead: 2000, output: 300, reasoning: 120 },
          content: [{ type: "thinking", thinking: "..." }, { type: "text", text: "Step 1 done." }],
        },
      }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 500, cacheRead: 3100, output: 150, reasoning: 30 },
          content: [{ type: "text", text: "All tests pass." }],
        },
      }),
    ].join("\n");

    stream.feed("not json\n");
    stream.feed(lines.slice(0, 120));
    stream.feed(lines.slice(120, 400));
    stream.feed(lines.slice(400));
    stream.flush();

    const snap = stream.snapshot();
    expect(snap.turns).toBe(2);
    expect(snap.toolCalls).toBe(5);
    expect(snap.lastTool).toBe("bash: npm run check && npm run test");
    expect(snap.touchedFiles).toEqual(["src/a.ts", "tests/a.test.ts"]);
    expect(snap.inputTokens).toBe(6600);
    expect(snap.outputTokens).toBe(450);
    expect(snap.reasoningTokens).toBe(150);
    expect(snap.finalText).toBe("All tests pass.");
    expect(snap.errorMessage).toBeUndefined();
  });

  it("counts cacheWrite tokens as input", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 10, cacheRead: 20, cacheWrite: 30, output: 5 },
          content: [{ type: "text", text: "ok" }],
        },
      })}\n`,
    );
    expect(stream.snapshot().inputTokens).toBe(60);
  });

  it("clears a transient assistant error after a later successful message", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: { role: "assistant", errorMessage: "Connection refused", content: [] },
      })}\n`,
    );
    expect(stream.snapshot().errorMessage).toBe("Connection refused");
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Recovered." }] },
      })}\n`,
    );
    expect(stream.snapshot().errorMessage).toBeUndefined();
    expect(stream.snapshot().finalText).toBe("Recovered.");
  });

  it("captures assistant errorMessage and top-level error events", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: { role: "assistant", errorMessage: "Connection refused", content: [] },
      })}\n`,
    );
    expect(stream.snapshot().errorMessage).toBe("Connection refused");
  });

  it("flush parses a trailing JSONL line with no newline", () => {
    const stream = new WorkerEventStream();
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: { role: "assistant", usage: { input: 100, output: 50 }, content: [{ type: "text", text: "Final." }] },
      })}\n`,
    );
    stream.feed(JSON.stringify({ type: "error", message: "Worker crashed" }));
    expect(stream.snapshot().errorMessage).toBeUndefined();
    stream.flush();
    const snap = stream.snapshot();
    expect(snap.errorMessage).toBe("Worker crashed");
    expect(snap.turns).toBe(1);
  });

  it("caps touchedFiles at MAX_TOUCHED_FILES", () => {
    const stream = new WorkerEventStream();
    for (let i = 0; i < MAX_TOUCHED_FILES + 5; i++) {
      const toolName = i % 2 === 0 ? "edit" : "write";
      stream.feed(
        `${JSON.stringify({
          type: "tool_execution_start",
          toolName,
          args: { path: `src/file-${String(i).padStart(3, "0")}.ts` },
        })}\n`,
      );
    }
    expect(stream.snapshot().touchedFiles).toHaveLength(MAX_TOUCHED_FILES);
  });
});
