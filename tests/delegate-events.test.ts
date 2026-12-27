import { describe, expect, it } from "vitest";
import { WorkerEventStream } from "../extensions/delegate/src/lib/events.ts";
import { MAX_TOUCHED_FILES } from "../extensions/delegate/src/lib/limits.ts";

describe("WorkerEventStream", () => {
  it("preserves long bash commands in lastTool without clipping", () => {
    const stream = new WorkerEventStream();
    const command = "npm run test -- tests/delegate-events.test.ts --reporter verbose && npm run check";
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

    // Feed across arbitrary chunk boundaries + malformed non-JSON noise.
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
    // Trailing top-level error event arrives without a terminating newline.
    stream.feed(
      `${JSON.stringify({
        type: "message_end",
        message: { role: "assistant", usage: { input: 100, output: 50 }, content: [{ type: "text", text: "Final." }] },
      })}\n`,
    );
    stream.feed(JSON.stringify({ type: "error", message: "Worker crashed" }));

    const beforeFlush = stream.snapshot();
    expect(beforeFlush.errorMessage).toBeUndefined();
    expect(beforeFlush.finalText).toBe("Final.");

    stream.flush();

    const snap = stream.snapshot();
    expect(snap.errorMessage).toBe("Worker crashed");
    // Flushing does not reprocess the already-fed newline-terminated lines.
    expect(snap.turns).toBe(1);
    expect(snap.inputTokens).toBe(100);
    expect(snap.outputTokens).toBe(50);
  });

  it("caps touchedFiles at MAX_TOUCHED_FILES", () => {
    const stream = new WorkerEventStream();
    // MAX_TOUCHED_FILES + 5 distinct files, alternating edit/write, plus repeats.
    for (let i = 0; i < MAX_TOUCHED_FILES + 5; i++) {
      const toolName = i % 2 === 0 ? "edit" : "write";
      stream.feed(
        `${JSON.stringify({
          type: "tool_execution_start",
          toolName,
          args: { path: `src/file-${String(i).padStart(3, "0")}.ts` },
        })}\n`,
      );
      // Repeated edits to an already-touched file must not count toward the cap.
      stream.feed(
        `${JSON.stringify({
          type: "tool_execution_start",
          toolName: "edit",
          args: { path: `src/file-${String(i).padStart(3, "0")}.ts` },
        })}\n`,
      );
    }

    const snap = stream.snapshot();
    expect(snap.toolCalls).toBe((MAX_TOUCHED_FILES + 5) * 2);
    expect(snap.touchedFiles).toHaveLength(MAX_TOUCHED_FILES);
    // Distinct files kept in insertion order; later files beyond the cap dropped.
    expect(snap.touchedFiles).toEqual(
      Array.from({ length: MAX_TOUCHED_FILES }, (_, i) => `src/file-${String(i).padStart(3, "0")}.ts`),
    );
  });
});
