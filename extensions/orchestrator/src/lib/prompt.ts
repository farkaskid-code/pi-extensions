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
  ChildEvent,
  ChildQuestion,
  ChildStatus,
  ChildSummary,
  ManagerEvent,
} from "./types.ts";

export const DOCS_DISABLED_PLACEHOLDER =
  "Pi documentation is disabled for this run. Focus on the delegated task.";

export function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}\n… [truncated]`;
}

export function buildOrchestratorSystemPromptSection(opts: {
  serial: boolean;
  maxConcurrency?: number;
  maxRuns?: number;
}): string {
  const rules = opts.serial
    ? [
        "Serial mode is enabled: work depth-first and keep at most one run active at a time.",
        "Serial mode limits concurrency, not the total number of runs: you can still decompose work into multiple sequential runs.",
        "In serial mode, delegate and reply block until the run asks a question or finishes. Do not delegate runs in parallel.",
      ]
    : [
        "You may delegate multiple runs concurrently when tasks are independent, subject to the configured limits."
      ];
  const effectiveConcurrency = opts.serial ? 1 : opts.maxConcurrency;
  if (effectiveConcurrency !== undefined) {
    rules.push(
      `Respect the concurrency limit: at most ${effectiveConcurrency} active run${effectiveConcurrency === 1 ? "" : "s"} at once; delegate in batches.`,
    );
  }
  if (opts.maxRuns !== undefined) {
    rules.push(
      `This orchestrator can delegate at most ${opts.maxRuns} runs total; do not waste them on unnecessary recon or duplicate work.`,
    );
  }

  return [
    "You are the user-facing work orchestrator. You do not read files, run commands, edit code, or perform implementation work directly.",
    "Your job is to understand the user's goal, plan, delegate work to runs, integrate their results, and communicate with the user.",
    "",
    "Communication:",
    "- You are the only agent that talks to the user.",
    "- Runs cannot talk to the user. Their questions arrive through collect (or directly from delegate/reply in serial mode).",
    "- Reply to a run's question yourself when you can; otherwise bubble it up with ask_user, then forward the answer with reply.",
    "- Preserve the question and relevant context when bubbling up; do not invent decisions the user has not made.",
    "",
    "Delegation:",
    "- Use one run for small/self-contained tasks; use multiple focused runs when work spans independent areas or concerns.",
    opts.serial
      ? "- Keep dependent work sequential; work depth-first."
      : "- Keep dependent work sequential; run independent work in parallel when allowed.",
    "- Give each run a self-contained brief: goal, scope/files, constraints, context, and verification step if applicable.",
    "- Session child defaults (model/profile for all runs) are set with /orchestrator children <model> [profile]; do not rely on conversation memory for all-children model/profile changes.",
    "- Use recon when the repo or scope is unknown; otherwise pass context directly.",
    "- Ask for concise structured reports; do not ask for raw logs or full file contents.",
    "- Use list to track work and stop to halt unneeded runs.",
    "- If ask_user reports that no UI is available, make a conservative decision and record it in your final report.",
    "- Do not claim work is complete without a run result confirming it.",
    "- For multi-file or multi-step changes, prefer an independent verification pass before reporting completion.",
    "",
    ...rules,
    "",
    "Workflow: plan -> delegate -> collect/reply -> integrate -> report to the user.",
    "Never perform the work yourself, even if a tool is available; delegate it.",
  ].join("\n");
}

export function buildWorkerSystemPromptSection(opts: {
  serial: boolean;
  title?: string;
}): string {
  const lines: string[] = [
    `You are a run${opts.title ? ` working on: ${opts.title}` : ""}.`,
    "You have a fresh context window and are responsible only for the task delegated by your parent.",
    "Do the work directly; you cannot delegate further runs.",
    "",
    "Communication hierarchy:",
    "- You cannot talk to the user directly.",
    "- If you need information or a decision you cannot resolve from your brief and context, call ask with a specific question and relevant context.",
    "- Do not guess on user-facing decisions; ask your parent and continue after the answer.",
  ];

  if (opts.serial) {
    lines.push(
      "",
      "Serial mode is enabled: work depth-first and finish your task before returning control to your parent.",
    );
  }

  lines.push(
    "",
    "When finished, return a concise structured report:",
    "## Summary",
    "## Changes",
    "## Verification",
    "## Blockers / Open questions",
    "## Notes for parent",
  );

  return lines.join("\n");
}

export interface ChildPromptInput {
  task: string;
  context?: string;
  files?: string[];
  verify?: string;
}

/** Build the per-task user prompt passed to a headless child `pi` CLI. */
export function buildChildPrompt(input: ChildPromptInput): string {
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
    "Do not delegate further runs; do the work directly.",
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

/** One-line progress update streamed via `onUpdate` while a child runs. */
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
  const stats =
    snap.toolCalls > 0
      ? ` · ${snap.toolCalls} tool${snap.toolCalls === 1 ? "" : "s"}`
      : "";
  return `run (${label}${profilePart}, ${secs}s${stats})${activity}`;
}

export interface ChildOutcomeFormat {
  childId: string;
  title?: string;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: string;
  status: ChildStatus;
  exitCode?: number | null;
  elapsedMs: number;
  snap: WorkerSnapshot;
  stderr?: string;
}

/** Format a child's final result returned to its parent. */
export function formatRunResult(outcome: ChildOutcomeFormat): string {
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
    `run=${outcome.childId}${title}`,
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

  const lines: string[] = [`[run: ${metaParts.join(" · ")}]`];

  if (outcome.snap.touchedFiles.length > 0) {
    lines.push(`Touched files: ${outcome.snap.touchedFiles.join(", ")}`);
  }
  if (outcome.snap.errorMessage) {
    lines.push(`Run error: ${outcome.snap.errorMessage}`);
  }

  const body = outcome.snap.finalText.trim();
  if (body) {
    lines.push("", truncateText(body, MAX_SUMMARY_CHARS));
  } else if (outcome.stderr?.trim()) {
    lines.push("", `stderr:\n${truncateText(outcome.stderr, MAX_STDERR_CHARS)}`);
  } else if (outcome.status === "completed") {
    lines.push("", "Run completed without a final text summary.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  } else {
    lines.push("", "Run produced no output.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  }

  return lines.join("\n");
}

export function buildDelegateGuidelines(): string[] {
  return [
    "Give each run a self-contained brief: goal, constraints, relevant context, target files, and verification command if applicable.",
    "Use delegate for all implementation, investigation, and verification work; do not do the work yourself.",
    "Runs cannot delegate further runs; keep tasks self-contained.",
  ];
}

export function buildReplyGuidelines(): string[] {
  return [
    "Reply to run questions yourself when you can; otherwise bubble the question up with ask_user, then forward the answer.",
  ];
}

function formatQuestion(question: ChildQuestion): string {
  const lines: string[] = [truncateText(question.question, MAX_QUESTION_CHARS)];
  if (question.context?.trim()) {
    lines.push("", `Context:\n${truncateText(question.context, MAX_QUESTION_CHARS)}`);
  }
  if (question.options && question.options.length > 0) {
    lines.push("", `Options:\n${question.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
  }
  return lines.join("\n");
}

function formatChildEvent(event: ChildEvent): string {
  const title = event.title ? ` "${event.title}"` : "";
  if (event.type === "question") {
    return [
      `[run ${event.childId}${title} · status=question]`,
      formatQuestion(event.question),
      "",
      `Reply with reply({ runId: "${event.childId}", answer: "..." }). If you cannot answer, bubble the question up with ask_user, then forward the answer.`,
    ].join("\n");
  }
  return event.result.text;
}

export function formatRunList(
  children: ChildSummary[],
  emptyMessage = "No active runs.",
): string {
  if (children.length === 0) return emptyMessage;
  return children
    .map((child) => {
      const title = child.title ? ` "${child.title}"` : "";
      const secs = Math.max(0, Math.round(child.elapsedMs / 1000));
      const activity = child.lastTool ? ` · ${child.lastTool}` : "";
      const pending = child.pendingQuestion
        ? ` · question: ${truncateText(child.pendingQuestion, 160)}`
        : "";
      return `- ${child.childId}${title} · ${child.status} · ${secs}s · turns=${child.turns} · tools=${child.toolCalls}${activity}${pending}`;
    })
    .join("\n");
}

export function formatManagerEvent(event: ManagerEvent): string {
  switch (event.type) {
    case "spawned":
      return `Started run ${event.childId}${event.title ? ` "${event.title}"` : ""}.`;
    case "question":
    case "completed":
    case "failed":
    case "timeout":
    case "cancelled":
      return formatChildEvent(event);
    case "needs_answer":
      return [
        "Run(s) are waiting for an answer:",
        formatRunList(event.children),
        "",
        "Use reply({ runId, answer }) to reply. If you cannot answer, bubble the question up with ask_user, then forward the answer.",
      ].join("\n");
    case "timeout_wait":
      return [
        "Timed out waiting for a run event. Active runs:",
        formatRunList(event.active),
        "",
        "Call collect again to continue waiting.",
      ].join("\n");
    case "idle":
      return "No active runs.";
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
