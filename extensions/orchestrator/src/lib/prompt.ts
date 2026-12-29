/**
 * Pure prompt construction and result/event formatting for the orchestrator
 * extension.
 */

import type { WorkerSnapshot } from "./events.ts";
import {
  MAX_ANSWER_CHARS,
  MAX_QUESTION_CHARS,
  MAX_STDERR_CHARS,
  MAX_SUMMARY_CHARS,
} from "./limits.ts";
import type {
  WorkerEvent,
  WorkerQuestion,
  WorkerStatus,
  WorkerSummary,
  ManagerEvent,
} from "./types.ts";

export const DOCS_DISABLED_PLACEHOLDER =
  "Pi documentation is disabled for this worker. Focus on the delegated task.";

export function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}\n… [truncated]`;
}

export function buildOrchestratorSystemPromptSection(opts: {
  serial: boolean;
  maxConcurrency?: number;
}): string {
  const lines = [
    "Orchestration is on.",
    "Treat a non-trivial goal as a set of isolated tasks. Delegate isolated tasks to workers in fresh contexts.",
    "Keep planning, decisions, and integration here.",
    "Workers cannot delegate further; questions arrive through collect/reply.",
  ];
  if (opts.serial) {
    lines.push("One worker at a time; delegate and reply wait until it yields.");
  } else if (opts.maxConcurrency !== undefined) {
    lines.push(`At most ${opts.maxConcurrency} workers may be active at once.`);
  }
  return lines.join("\n");
}

export function buildWorkerSystemPromptSection(opts: {
  serial: boolean;
  title?: string;
}): string {
  const lines: string[] = [
    `You are a worker${opts.title ? ` working on: ${opts.title}` : ""}.`,
    "Do the delegated task directly.",
    "Ask when blocked. Return a concise report.",
  ];
  if (opts.serial) {
    lines.push("Work depth-first.");
  }
  return lines.join("\n");
}

export interface WorkerPromptInput {
  task: string;
  context?: string;
  files?: string[];
  verify?: string;
}

/** Build the per-task user prompt passed to a headless worker `pi` CLI. */
export function buildWorkerPrompt(input: WorkerPromptInput): string {
  const sections: string[] = [input.task.trim()];

  if (input.context?.trim()) {
    sections.push(`Context from parent:\n${input.context.trim()}`);
  }

  const files = (input.files ?? []).map((f) => f.trim()).filter(Boolean);
  if (files.length > 0) {
    sections.push(`Target files / scope:\n${files.map((f) => `- ${f}`).join("\n")}`);
  }

  const rules: string[] = [
    "Stay strictly within the requested scope; make minimal, clean changes.",
    "Do not run git commit, git push, or other destructive git operations.",
    "If you are blocked or need a decision you cannot make, use ask instead of guessing.",
    "Workers cannot delegate further; do the work directly."
  ];
  if (input.verify?.trim()) {
    rules.push(
      `Before finishing, run this verification command and fix any errors: \`${input.verify.trim()}\`.`,
    );
  }
  rules.push(
    "End with a concise structured report: Summary, Changes, Verification, Blockers / Open questions, Notes for parent.",
  );

  sections.push(`Constraints:\n${rules.map((r) => `- ${r}`).join("\n")}`);
  return sections.join("\n\n");
}

function shortModelName(model: string | undefined): string {
  if (!model) return "worker";
  const slash = model.lastIndexOf("/");
  const name = slash >= 0 ? model.slice(slash + 1) : model;
  return name.length > 36 ? `${name.slice(0, 36)}…` : name;
}

/** One-line progress update streamed via `onUpdate` while a worker runs. */
export function formatProgressLine(
  model: string | undefined,
  modelDisplayName: string | undefined,
  profile: string | undefined,
  elapsedMs: number,
  snap: WorkerSnapshot,
): string {
  const label = modelDisplayName ?? shortModelName(model);
  const profilePart = profile ? ` · ${profile}` : "";
  const secs = Math.max(0, Math.round(elapsedMs / 1000));
  const activity = snap.lastTool ? `: ${snap.lastTool}` : ": starting…";
  // Tool count is shown in the status row, not the progress line.
  return `worker (${label}${profilePart}, ${secs}s)${activity}`;
}

export interface WorkerOutcomeFormat {
  workerId: string;
  title?: string;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: string;
  status: WorkerStatus;
  exitCode?: number | null;
  elapsedMs: number;
  snap: WorkerSnapshot;
  stderr?: string;
}

/** Format a worker's final result returned to its parent. */
export function formatWorkerResult(outcome: WorkerOutcomeFormat): string {
  const label = outcome.modelDisplayName ?? shortModelName(outcome.model) ?? "default";
  const secs = (outcome.elapsedMs / 1000).toFixed(1);
  const title = outcome.title ? ` "${outcome.title}"` : "";
  const calibration =
    outcome.profile && outcome.profile !== "off"
      ? outcome.profile
      : outcome.profile === "off"
        ? `off · ${outcome.thinking ?? "default"}`
        : outcome.thinking ?? "default";
  const metaParts = [
    `worker=${outcome.workerId}${title}`,
    label,
    calibration,
    `status=${outcome.status}`,
    `time=${secs}s`,
    `turns=${outcome.snap.turns}`,
    `tools=${outcome.snap.toolCalls}`,
  ];
  if (outcome.exitCode !== undefined && outcome.exitCode !== null) {
    metaParts.push(`exit=${outcome.exitCode}`);
  }
  if (outcome.snap.outputTokens > 0) {
    metaParts.push(`out=${outcome.snap.outputTokens}tok`);
  }

  const lines: string[] = [`[worker: ${metaParts.join(" · ")}]`];

  if (outcome.snap.touchedFiles.length > 0) {
    lines.push(`Touched files: ${outcome.snap.touchedFiles.join(", ")}`);
  }
  if (outcome.snap.errorMessage) {
    lines.push(`Worker error: ${outcome.snap.errorMessage}`);
  }

  const body = outcome.snap.finalText.trim();
  if (body) {
    lines.push("", truncateText(body, MAX_SUMMARY_CHARS));
  } else if (outcome.stderr?.trim()) {
    lines.push("", `stderr:\n${truncateText(outcome.stderr, MAX_STDERR_CHARS)}`);
  } else if (outcome.status === "completed") {
    lines.push("", "Worker completed without a final text summary.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  } else {
    lines.push("", "Worker produced no output.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  }

  return lines.join("\n");
}

export function buildDelegateGuidelines(): string[] {
  return [
    "Give each worker a self-contained brief.",
    "Workers report concisely and cannot delegate further.",
  ];
}

export function buildReplyGuidelines(): string[] {
  return [
    "Reply to worker questions yourself when you can; otherwise bubble the question up with ask_user, then forward the answer."
  ];
}

function formatQuestion(question: WorkerQuestion): string {
  const lines: string[] = [truncateText(question.question, MAX_QUESTION_CHARS)];
  if (question.context?.trim()) {
    lines.push("", `Context:\n${truncateText(question.context, MAX_QUESTION_CHARS)}`);
  }
  if (question.options && question.options.length > 0) {
    lines.push("", `Options:\n${question.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
  }
  return lines.join("\n");
}

function formatWorkerEvent(event: WorkerEvent): string {
  const title = event.title ? ` "${event.title}"` : "";
  if (event.type === "question") {
    return [
      `[worker ${event.workerId}${title} · status=question]`,
      formatQuestion(event.question),
      "",
      `Reply with reply({ runId: "${event.workerId}", answer: "..." }). If you cannot answer, bubble the question up with ask_user, then forward the answer.`,
    ].join("\n");
  }
  return event.result.text;
}

export function formatWorkerList(
  workers: WorkerSummary[],
  emptyMessage = "No active workers."
): string {
  if (workers.length === 0) return emptyMessage;
  return workers
    .map((worker) => {
      const title = worker.title ? ` "${worker.title}"` : "";
      const secs = Math.max(0, Math.round(worker.elapsedMs / 1000));
      const activity = worker.lastTool ? ` · ${worker.lastTool}` : "";
      const pending = worker.pendingQuestion
        ? ` · question: ${truncateText(worker.pendingQuestion, 160)}`
        : "";
      return `- ${worker.workerId}${title} · ${worker.status} · ${secs}s · turns=${worker.turns} · tools=${worker.toolCalls}${activity}${pending}`;
    })
    .join("\n");
}

export function formatManagerEvent(event: ManagerEvent): string {
  switch (event.type) {
    case "spawned":
      return `Started worker ${event.workerId}${event.title ? ` "${event.title}"` : ""}.`;
    case "question":
    case "completed":
    case "failed":
    case "timeout":
    case "cancelled":
      return formatWorkerEvent(event);
    case "needs_answer":
      return [
        "Workers are waiting for an answer:",
        formatWorkerList(event.workers),
        "",
        "Use reply({ runId, answer }) to reply. If you cannot answer, bubble the question up with ask_user, then forward the answer.",
      ].join("\n");
    case "timeout_wait":
      return [
        "Timed out waiting for a worker event. Active workers:",
        formatWorkerList(event.active),
        "",
        "Call collect again to continue waiting.",
      ].join("\n");
    case "idle":
      return "No active workers.";
  }
}

export function formatQuestionForUser(
  question: string,
  context?: string,
  options?: string[],
): string {
  const lines: string[] = [truncateText(question, MAX_QUESTION_CHARS)];
  if (context?.trim()) {
    lines.push("", `Context:\n${truncateText(context, MAX_QUESTION_CHARS)}`);
  }
  if (options && options.length > 0) {
    lines.push("", `Options:\n${options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
  }
  return lines.join("\n");
}

export function clipAnswer(answer: string): string {
  return truncateText(answer, MAX_ANSWER_CHARS);
}
