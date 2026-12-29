/**
 * Pure incremental JSONL parser for `pi --mode json` worker stdout.
 *
 * Extracts turns, tool activity, touched files (from `edit`/`write` args),
 * token usage, final assistant text, and error reasons without requiring Pi
 * host imports.
 */

import { MAX_EVENT_LINE_CHARS, MAX_TOUCHED_FILES } from "./limits.ts";

export interface WorkerSnapshot {
  turns: number;
  toolCalls: number;
  lastTool?: string;
  touchedFiles: string[];
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** Prompt size of the most recent turn (input + cacheRead + cacheWrite), i.e. current context usage. */
  contextTokens: number;
  /** Number of successful compactions observed. */
  compactions: number;
  /** The most recent successful compaction, when its result carried token counts. */
  lastCompaction?: {
    reason?: string;
    tokensBefore?: number;
    tokensAfter?: number;
  };
  finalText: string;
  errorMessage?: string;
}

function summarizeToolArg(toolName: string, args: unknown): string {
  if (!args || typeof args !== "object") return toolName;
  const obj = args as Record<string, unknown>;
  if (typeof obj.path === "string" && obj.path.trim()) {
    return `${toolName} ${obj.path.trim()}`;
  }
  if (typeof obj.command === "string" && obj.command.trim()) {
    const flat = obj.command.trim().replace(/\s+/g, " ");
    return `${toolName}: ${flat}`;
  }
  if (typeof obj.action === "string") {
    return `${toolName} ${obj.action}`;
  }
  return toolName;
}

export class WorkerEventStream {
  private buffer = "";
  private turns = 0;
  private toolCalls = 0;
  private lastTool: string | undefined;
  private readonly touched = new Set<string>();
  private inputTokens = 0;
  private outputTokens = 0;
  private reasoningTokens = 0;
  private contextTokens = 0;
  private compactions = 0;
  private lastCompaction: WorkerSnapshot["lastCompaction"];
  private finalText = "";
  private errorMessage: string | undefined;

  /**
   * Feed a raw UTF-8 stdout chunk. Returns `true` if observable progress state
   * changed (useful to throttle `onUpdate` emissions).
   */
  feed(chunk: string): boolean {
    if (!chunk) return false;
    this.buffer += chunk;
    let changed = false;

    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line && line.length <= MAX_EVENT_LINE_CHARS && this.processLine(line)) {
        changed = true;
      }
    }
    if (this.buffer.length > MAX_EVENT_LINE_CHARS) {
      this.buffer = "";
    }

    return changed;
  }

  /** Flush any trailing partial line when the worker stdout closes. */
  flush(): void {
    const rest = this.buffer.trim();
    this.buffer = "";
    if (rest) this.processLine(rest);
  }

  private processLine(line: string): boolean {
    let ev: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object") return false;
      ev = parsed as Record<string, unknown>;
    } catch {
      return false;
    }

    const type = ev.type;

    if (type === "tool_execution_start") {
      const toolName = typeof ev.toolName === "string" ? ev.toolName : "tool";
      const args = ev.args;
      this.toolCalls++;
      this.lastTool = summarizeToolArg(toolName, args);
      if (
        (toolName === "edit" || toolName === "write") &&
        args &&
        typeof args === "object" &&
        typeof (args as Record<string, unknown>).path === "string"
      ) {
        const path = String((args as Record<string, unknown>).path).trim();
        if (path && this.touched.size < MAX_TOUCHED_FILES) {
          this.touched.add(path);
        }
      }
      return true;
    }

    if (type === "message_end") {
      const msg = ev.message as Record<string, unknown> | undefined;
      if (!msg || msg.role !== "assistant") return false;
      this.turns++;

      const usage = msg.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        const inp =
          (Number(usage.input) || 0) +
          (Number(usage.cacheRead) || 0) +
          (Number(usage.cacheWrite) || 0);
        const out = Number(usage.output) || 0;
        const reas = Number(usage.reasoning) || 0;
        this.inputTokens += inp;
        this.outputTokens += out;
        this.reasoningTokens += reas;
        this.contextTokens = inp;
      }

      if (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
        this.errorMessage = msg.errorMessage.trim();
      } else {
        // A later successful assistant message clears a transient earlier error.
        this.errorMessage = undefined;
      }

      const content = msg.content;
      if (Array.isArray(content)) {
        const texts: string[] = [];
        for (const block of content) {
          if (
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "text" &&
            typeof (block as Record<string, unknown>).text === "string"
          ) {
            const text = String((block as Record<string, unknown>).text).trim();
            if (text) texts.push(text);
          }
        }
        if (texts.length > 0) {
          this.finalText = texts.join("\n\n");
        }
      }
      return true;
    }

    if (type === "compaction_end") {
      // Only an explicit `aborted: false` is a successful compaction; aborted or
      // unflagged endings must not inflate the count.
      if (ev.aborted === false) {
        this.compactions++;
        // Describe only this compaction: a tokenless compaction must not leave
        // the previous one's sizes attached to the new count.
        this.lastCompaction = undefined;
        const result = ev.result as Record<string, unknown> | undefined;
        if (result && typeof result === "object") {
          const tokensBefore = Number(result.tokensBefore) || undefined;
          const tokensAfter = Number(result.estimatedTokensAfter) || undefined;
          if (tokensBefore || tokensAfter || typeof ev.reason === "string") {
            this.lastCompaction = {
              ...(typeof ev.reason === "string" ? { reason: ev.reason } : {}),
              ...(tokensBefore ? { tokensBefore } : {}),
              ...(tokensAfter ? { tokensAfter } : {}),
            };
          }
        }
        return true;
      }
      return false;
    }

    if (type === "error" && typeof ev.message === "string" && ev.message.trim()) {
      this.errorMessage = ev.message.trim();
      return true;
    }

    return false;
  }

  snapshot(): WorkerSnapshot {
    return {
      turns: this.turns,
      toolCalls: this.toolCalls,
      lastTool: this.lastTool,
      touchedFiles: [...this.touched],
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      reasoningTokens: this.reasoningTokens,
      contextTokens: this.contextTokens,
      compactions: this.compactions,
      lastCompaction: this.lastCompaction,
      finalText: this.finalText,
      errorMessage: this.errorMessage,
    };
  }
}
