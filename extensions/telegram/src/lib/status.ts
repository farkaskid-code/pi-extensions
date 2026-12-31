/**
 * `/status` formatting: context usage and compaction history.
 * Pure: takes plain values, returns Telegram-ready lines.
 */

import type { ContextUsage, ExtensionContext } from "@earendil-works/pi-coding-agent";

export type CompactionReason = "manual" | "threshold" | "overflow";

export interface LastCompaction {
  /** What triggered the compaction. */
  reason: CompactionReason;
  /** Tokens before compaction, when known. */
  tokensBefore?: number;
  /** Epoch ms when the compaction completed (or failed). */
  at: number;
  /** True when the last compaction failed or was aborted. */
  failed: boolean;
  /** Failure detail, when available. */
  errorMessage?: string;
}

export interface CompactionState {
  /** Number of successful compactions in this session. */
  count: number;
  /** Most recent compaction, or undefined when none yet. */
  last?: LastCompaction;
}

/** Count compaction entries on the current branch (best-effort). */
export function countCompactions(ctx: ExtensionContext): number {
  try {
    return ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length;
  } catch {
    return 0;
  }
}

function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

/** `context: 12,400 / 200,000 (6%)` — or `unknown` when tokens are unavailable. */
export function formatContextLine(usage: ContextUsage | undefined): string {
  if (!usage) return "context: unknown";
  if (usage.tokens === null) return `context: unknown / ${formatNumber(usage.contextWindow)}`;
  const pct = usage.percent === null ? "" : ` (${Math.round(usage.percent)}%)`;
  return `context: ${formatNumber(usage.tokens)} / ${formatNumber(usage.contextWindow)}${pct}`;
}

/** Relative age, e.g. `just now`, `2m ago`, `1h ago`. */
export function formatAgo(at: number, now: number): string {
  const secs = Math.max(0, Math.floor((now - at) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

/** `compactions: 2 | last: threshold · 180,000 tokens before · 2m ago` */
export function formatCompactionLine(state: CompactionState, now: number): string {
  if (!state.last) return `compactions: ${state.count}`;
  const last = state.last;
  const parts = [`compactions: ${state.count}`];
  const detail = last.failed
    ? `last failed: ${last.reason}${last.errorMessage ? ` · ${last.errorMessage}` : ""}`
    : `last: ${last.reason}`;
  parts.push(detail);
  if (!last.failed && last.tokensBefore !== undefined) {
    parts.push(`${formatNumber(last.tokensBefore)} tokens before`);
  }
  parts.push(formatAgo(last.at, now));
  return parts.join(" · ");
}

/** Full `/status` body: session line, context line, compaction line. */
export function formatStatus(opts: {
  idle: boolean;
  queued: number;
  model: string;
  enabled: boolean;
  usage: ContextUsage | undefined;
  compaction: CompactionState;
  now: number;
}): string {
  return [
    `status: ${opts.idle ? "idle" : "busy"} | queued ${opts.queued} | model ${opts.model} | enabled ${opts.enabled}`,
    formatContextLine(opts.usage),
    formatCompactionLine(opts.compaction, opts.now),
  ].join("\n");
}
