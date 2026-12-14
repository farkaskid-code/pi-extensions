/**
 * Pure worker prompt construction and structured result/progress formatting.
 */

import type { WorkerSnapshot } from "./events.ts";
import { MAX_STDERR_CHARS, MAX_SUMMARY_CHARS } from "./limits.ts";

export interface DelegateTaskInput {
  task: string;
  files?: string[];
  verify?: string;
}

/** Build the self-contained prompt passed to the headless worker `pi` CLI. */
export function buildWorkerPrompt(input: DelegateTaskInput): string {
  const sections: string[] = [input.task.trim()];

  const files = (input.files ?? []).map((f) => f.trim()).filter(Boolean);
  if (files.length > 0) {
    sections.push(`Target files / scope:\n${files.map((f) => `- ${f}`).join("\n")}`);
  }

  const rules: string[] = [
    "Stay strictly within the requested scope; make minimal, clean changes.",
    "Do not run git commit, git push, or other destructive git operations.",
  ];
  if (input.verify?.trim()) {
    rules.push(`Before finishing, run this verification command and fix any errors: \`${input.verify.trim()}\`.`);
  }
  rules.push("End with a concise summary of files changed, verification results, and any blockers.");

  sections.push(`Constraints:\n${rules.map((r) => `- ${r}`).join("\n")}`);
  return sections.join("\n\n");
}

function shortModelName(model: string | undefined): string {
  if (!model) return "worker";
  const slash = model.lastIndexOf("/");
  const name = slash >= 0 ? model.slice(slash + 1) : model;
  return name.length > 36 ? `${name.slice(0, 36)}…` : name;
}

/** One-line progress update streamed via `onUpdate` while the worker runs. */
export function formatProgressLine(
  model: string | undefined,
  elapsedMs: number,
  snap: WorkerSnapshot,
  queued = false,
): string {
  const label = shortModelName(model);
  const secs = Math.max(0, Math.round(elapsedMs / 1000));
  if (queued) return `delegate (${label}): queued for worker slot (${secs}s)…`;
  const activity = snap.lastTool ? `: ${snap.lastTool}` : ": starting…";
  const stats =
    snap.toolCalls > 0
      ? ` · ${snap.toolCalls} tool${snap.toolCalls === 1 ? "" : "s"}`
      : "";
  return `delegate (${label}, ${secs}s${stats})${activity}`;
}

export interface WorkerOutcomeFormat {
  model?: string;
  thinking: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  elapsedMs: number;
  snap: WorkerSnapshot;
  stderr?: string;
}

/** Format the final worker result returned to the orchestrator LLM. */
export function formatWorkerResult(outcome: WorkerOutcomeFormat): string {
  const label = outcome.model ?? "default";
  const secs = (outcome.elapsedMs / 1000).toFixed(1);
  const status = outcome.aborted
    ? "aborted"
    : outcome.timedOut
      ? "timed out"
      : outcome.exitCode === 0 && !outcome.snap.errorMessage
        ? "ok"
        : `failed (exit ${outcome.exitCode ?? "null"})`;

  const metaParts = [
    `worker=${label}`,
    `thinking=${outcome.thinking}`,
    `status=${status}`,
    `time=${secs}s`,
    `turns=${outcome.snap.turns}`,
    `tools=${outcome.snap.toolCalls}`,
  ];
  if (outcome.snap.outputTokens > 0) {
    metaParts.push(`out=${outcome.snap.outputTokens}tok`);
  }

  const lines: string[] = [`[delegate: ${metaParts.join(" · ")}]`];

  if (outcome.snap.touchedFiles.length > 0) {
    lines.push(`Touched files: ${outcome.snap.touchedFiles.join(", ")}`);
  }

  if (outcome.snap.errorMessage) {
    lines.push(`Worker error: ${outcome.snap.errorMessage}`);
  }

  const body = outcome.snap.finalText.trim();
  if (body) {
    const clipped =
      body.length > MAX_SUMMARY_CHARS
        ? `${body.slice(0, MAX_SUMMARY_CHARS).trimEnd()}\n… [truncated]`
        : body;
    lines.push("", clipped);
  } else if (outcome.stderr?.trim()) {
    const err = outcome.stderr.trim();
    const clipped =
      err.length > MAX_STDERR_CHARS ? `${err.slice(0, MAX_STDERR_CHARS).trimEnd()}…` : err;
    lines.push("", `stderr:\n${clipped}`);
  } else if (status !== "ok") {
    lines.push("", "Worker produced no output.");
  }

  return lines.join("\n");
}
