/**
 * Pure formatting helpers for the awareness extension: the per-turn status
 * footer and line-numbered read output.
 */

export interface TurnMetrics {
  turn: number;
  contextTokens: number | null;
  contextWindow: number;
  contextPercent: number | null;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  elapsedMs: number;
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value >= 1_000_000) {
    const m = (value / 1_000_000).toFixed(1);
    // Rounding just below 1e9 would claim 1000.0M; stay below the next unit.
    return m === "1000.0" ? "999.9M" : `${m}M`;
  }
  if (value >= 1_000) {
    const k = (value / 1_000).toFixed(1);
    // 999,999 rounds to 1000.0k; cap just below 1M instead.
    return k === "1000.0" ? "999.9k" : `${k}k`;
  }
  return String(Math.round(value));
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes}m${String(rest).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatStatusLine(metrics: TurnMetrics): string {
  const parts = [`turn ${metrics.turn}`];
  if (metrics.contextTokens !== null && metrics.contextWindow > 0) {
    const percent =
      metrics.contextPercent !== null ? ` (${Math.round(metrics.contextPercent)}%)` : "";
    parts.push(
      `ctx ${formatTokens(metrics.contextTokens)}/${formatTokens(metrics.contextWindow)}${percent}`,
    );
  }
  const input =
    metrics.cacheReadTokens > 0
      ? `in ${formatTokens(metrics.inputTokens)} (cached ${formatTokens(metrics.cacheReadTokens)})`
      : `in ${formatTokens(metrics.inputTokens)}`;
  parts.push(input);
  parts.push(`out ${formatTokens(metrics.outputTokens)}`);
  if (metrics.costUsd >= 0.01) parts.push(`$${metrics.costUsd.toFixed(2)}`);
  parts.push(formatElapsed(metrics.elapsedMs));
  return `[status] ${parts.join(" | ")}`;
}

const READ_NOTICE_PATTERNS = [
  /^\[Showing lines \d+-\d+ of \d+/,
  /^\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/,
  /^\[Line \d+ is .* exceeds .* limit\. Use bash:/,
];

/** True for the continuation notices emitted by Pi's read tool. */
export function isReadNotice(line: string): boolean {
  const trimmed = line.trim();
  return READ_NOTICE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Prefix each line of `read` output with its absolute 1-based line number.
 * Continuation notices emitted by the read tool (e.g. `[Showing lines 1-100
 * of 200...]`) and the blank separator before them are left unprefixed. Only
 * the final line is checked so ordinary file lines like `[dependencies]` are
 * still numbered.
 */
export function addLineNumbers(text: string, startLine = 1): string {
  const lines = text.split("\n");
  // A trailing newline produces a final empty element that is not a file line.
  const trailingNewline = text.endsWith("\n");
  if (trailingNewline) lines.pop();
  const lastIndex = lines.length - 1;
  const lastIsNotice = lastIndex >= 0 && isReadNotice(lines[lastIndex] ?? "");
  const out: string[] = [];
  let lineNumber = Math.max(1, Math.floor(startLine));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (lastIsNotice && i === lastIndex) {
      out.push(line);
      continue;
    }
    if (lastIsNotice && i === lastIndex - 1 && line === "") {
      out.push(line);
      continue;
    }
    out.push(`${lineNumber}│ ${line}`);
    lineNumber++;
  }
  return out.join("\n") + (trailingNewline ? "\n" : "");
}
