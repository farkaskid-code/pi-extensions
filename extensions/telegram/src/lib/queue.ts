/**
 * Prompt queue (Telegram messages arriving while the agent is busy) and the
 * reply accumulator (assistant `text_delta`s flushed on `agent_end`).
 * Pure helpers over plain arrays / strings; the wiring owns the state.
 */

export type PromptQueue = string[];

/** Append a prompt; returns the new queue length. */
export function enqueuePrompt(queue: PromptQueue, text: string): number {
  queue.push(text);
  return queue.length;
}

/** Peek at the oldest prompt without removing it, or null when empty. */
export function peekNextPrompt(queue: PromptQueue): string | null {
  return queue.length > 0 ? queue[0] : null;
}

/** Remove and return the oldest prompt, or null when empty. */
export function takeNextPrompt(queue: PromptQueue): string | null {
  return queue.length > 0 ? queue.shift()! : null;
}

/** Accumulate streamed assistant text for one run. */
export function appendReplyDelta(buffer: string, delta: string): string {
  return buffer + delta;
}

/** Return the accumulated reply and reset the buffer to empty. */
export function flushReply(buffer: string): { text: string; buffer: string } {
  return { text: buffer, buffer: "" };
}
