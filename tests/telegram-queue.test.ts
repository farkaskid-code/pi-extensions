import { describe, expect, it } from "vitest";
import {
  appendReplyDelta,
  drainPrompts,
  enqueuePrompt,
  flushReply,
  queueSize,
  takeNextPrompt,
  type PromptQueue,
} from "../extensions/telegram/src/lib/queue.ts";

describe("prompt queue", () => {
  it("enqueues FIFO and takes oldest first", () => {
    const queue: PromptQueue = [];
    expect(enqueuePrompt(queue, "first")).toBe(1);
    expect(enqueuePrompt(queue, "second")).toBe(2);
    expect(queueSize(queue)).toBe(2);
    expect(takeNextPrompt(queue)).toBe("first");
    expect(takeNextPrompt(queue)).toBe("second");
    expect(takeNextPrompt(queue)).toBeNull();
  });

  it("drains all queued prompts in order", () => {
    const queue: PromptQueue = [];
    enqueuePrompt(queue, "a");
    enqueuePrompt(queue, "b");
    expect(drainPrompts(queue)).toEqual(["a", "b"]);
    expect(queueSize(queue)).toBe(0);
  });

  it("accumulates and flushes reply deltas", () => {
    let buffer = "";
    buffer = appendReplyDelta(buffer, "Hello ");
    buffer = appendReplyDelta(buffer, "world");
    expect(flushReply(buffer)).toEqual({ text: "Hello world", buffer: "" });
  });
});
