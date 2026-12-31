import { describe, expect, it } from "vitest";
import {
  appendReplyDelta,
  enqueuePrompt,
  flushReply,
  peekNextPrompt,
  takeNextPrompt,
  type PromptQueue,
} from "../extensions/telegram/src/lib/queue.ts";

describe("prompt queue", () => {
  it("enqueues FIFO and takes oldest first", () => {
    const queue: PromptQueue = [];
    expect(enqueuePrompt(queue, "first")).toBe(1);
    expect(enqueuePrompt(queue, "second")).toBe(2);
    expect(peekNextPrompt(queue)).toBe("first");
    expect(peekNextPrompt(queue)).toBe("first"); // peek does not remove
    expect(takeNextPrompt(queue)).toBe("first");
    expect(takeNextPrompt(queue)).toBe("second");
    expect(takeNextPrompt(queue)).toBeNull();
    expect(peekNextPrompt(queue)).toBeNull();
  });

  it("accumulates and flushes reply deltas", () => {
    let buffer = "";
    buffer = appendReplyDelta(buffer, "Hello ");
    buffer = appendReplyDelta(buffer, "world");
    expect(flushReply(buffer)).toEqual({ text: "Hello world", buffer: "" });
  });
});
