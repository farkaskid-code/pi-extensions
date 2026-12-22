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
  "Pi documentation is disabled for this subagent. Focus on the delegated task.";

export function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}\n… [truncated]`;
}

export function buildOrchestratorSystemPromptSection(opts: {
  serial: boolean;
  maxConcurrency?: number;
  maxChildren?: number;
}): string {
  const rules = opts.serial
    ? [
        "Serial mode is enabled: work depth-first and keep at most one subagent active at a time.",
        "Serial mode limits concurrency, not the total number of subagents: you can still decompose work into multiple sequential subagents.",
        "In serial mode, spawn_subagent and answer_subagent block until the child asks a question or finishes. Do not try to run subagents in parallel.",
      ]
    : [
        "You may run multiple subagents concurrently when tasks are independent, subject to the configured limits.",
      ];
  const effectiveConcurrency = opts.serial ? 1 : opts.maxConcurrency;
  if (effectiveConcurrency !== undefined) {
    rules.push(
      `Respect the concurrency limit: at most ${effectiveConcurrency} active subagent${effectiveConcurrency === 1 ? "" : "s"} at once; spawn in batches.`,
    );
  }
  if (opts.maxChildren !== undefined) {
    rules.push(
      `This orchestrator can spawn at most ${opts.maxChildren} subagents total; do not waste them on unnecessary recon or duplicate work.`,
    );
  }

  return [
    "You are the user-facing work orchestrator. You do not read files, run commands, edit code, or perform implementation work directly.",
    "Your job is to understand the user's goal, assess task complexity, plan, delegate work to subagents, integrate their results, and communicate with the user.",
    "",
    "Communication hierarchy:",
    "- You are the only agent that talks to the user.",
    "- Subagents cannot talk to the user. Their questions arrive through wait_subagent (or directly from spawn_subagent/answer_subagent in serial mode).",
    "- Answer a subagent's question yourself when you can from the user's request, your plan, and the context you already have.",
    "- If you cannot answer, use ask_user to bubble the question up to the user, then forward the answer with answer_subagent.",
    "- Preserve the question and relevant context when bubbling up; do not invent decisions the user has not made.",
    "",
    "Delegation rules:",
    "- For a simple task, spawn one subagent with a self-contained brief and let it do the work.",
    "- For a complex task, decompose it into independent subtasks and spawn subagents for them.",
    opts.serial
      ? "- Work depth-first and spawn one subagent at a time."
      : "- Spawn independent subtasks in parallel immediately; do not serialize independent work.",
    "- Do not spawn a separate recon subagent solely to read a spec file named by the user; pass the path to the subagent that will do the work. Use recon only when the repo is unknown/large or the spec is ambiguous.",
    "- Avoid over-delegation: do not spawn a subagent for a single small file or trivial edit; workers should do small tasks directly.",
    "- Give every subagent a self-contained brief: goal, constraints, relevant context, target files, and verification command if applicable.",
    "- Ask for concise structured reports (summary, changes, verification, blockers, notes). Do not ask for raw logs or full file contents.",
    "- Use list_subagents to track active work and cancel_subagent to stop work that is no longer needed.",
    "- If ask_user reports that no UI is available, make a conservative decision and record it in your final report.",
    "- Do not claim work is complete without a subagent result confirming it.",
    "- For multi-step work, consider an independent verification pass before reporting completion.",
    "",
    ...rules,
    "",
    "Workflow: plan -> spawn_subagent -> wait_subagent/answer_subagent -> integrate -> report to the user.",
    "Never perform the work yourself, even if a tool is available; delegate it.",
  ].join("\n");
}

export function buildWorkerSystemPromptSection(opts: {
  serial: boolean;
  title?: string;
}): string {
  const lines: string[] = [
    `You are a subagent${opts.title ? ` working on: ${opts.title}` : ""}.`,
    "You have a fresh context window and are responsible only for the task delegated by your parent.",
    "Do the work directly; you cannot spawn further subagents.",
    "",
    "Communication hierarchy:",
    "- You cannot talk to the user directly.",
    "- If you need information or a decision you cannot resolve from your brief and context, call ask_parent with a specific question and relevant context.",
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
    "If you are blocked or need a decision you cannot make, use ask_parent instead of guessing.",
    "Do not spawn subagents; do the work directly.",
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
  elapsedMs: number,
  snap: WorkerSnapshot,
): string {
  const label = shortModelName(model);
  const secs = Math.max(0, Math.round(elapsedMs / 1000));
  const activity = snap.lastTool ? `: ${snap.lastTool}` : ": starting…";
  const stats =
    snap.toolCalls > 0
      ? ` · ${snap.toolCalls} tool${snap.toolCalls === 1 ? "" : "s"}`
      : "";
  return `subagent (${label}, ${secs}s${stats})${activity}`;
}

export interface ChildOutcomeFormat {
  childId: string;
  title?: string;
  model?: string;
  thinking?: string;
  status: ChildStatus;
  exitCode?: number | null;
  elapsedMs: number;
  snap: WorkerSnapshot;
  stderr?: string;
}

/** Format a child's final result returned to its parent. */
export function formatChildResult(outcome: ChildOutcomeFormat): string {
  const label = outcome.model ?? "default";
  const secs = (outcome.elapsedMs / 1000).toFixed(1);
  const title = outcome.title ? ` "${outcome.title}"` : "";
  const metaParts = [
    `child=${outcome.childId}${title}`,
    `model=${label}`,
    `thinking=${outcome.thinking ?? "default"}`,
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

  const lines: string[] = [`[subagent: ${metaParts.join(" · ")}]`];

  if (outcome.snap.touchedFiles.length > 0) {
    lines.push(`Touched files: ${outcome.snap.touchedFiles.join(", ")}`);
  }
  if (outcome.snap.errorMessage) {
    lines.push(`Subagent error: ${outcome.snap.errorMessage}`);
  }

  const body = outcome.snap.finalText.trim();
  if (body) {
    lines.push("", truncateText(body, MAX_SUMMARY_CHARS));
  } else if (outcome.stderr?.trim()) {
    lines.push("", `stderr:\n${truncateText(outcome.stderr, MAX_STDERR_CHARS)}`);
  } else if (outcome.status === "completed") {
    lines.push("", "Subagent completed without a final text summary.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  } else {
    lines.push("", "Subagent produced no output.");
    if (outcome.snap.lastTool) {
      lines.push(`Last activity: ${outcome.snap.lastTool}`);
    }
  }

  return lines.join("\n");
}

export function buildSpawnSubagentGuidelines(): string[] {
  return [
    "Give each subagent a self-contained brief: goal, constraints, relevant context, target files, and verification command if applicable.",
    "Use spawn_subagent for all implementation, investigation, and verification work; do not do the work yourself.",
    "Workers cannot spawn further subagents; keep tasks self-contained.",
  ];
}

export function buildAnswerSubagentGuidelines(): string[] {
  return [
    "Answer subagent questions yourself when you can; otherwise bubble the question up with ask_user, then forward the answer.",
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
      `[subagent ${event.childId}${title} · status=question]`,
      formatQuestion(event.question),
      "",
      `Answer with answer_subagent({ childId: "${event.childId}", answer: "..." }). If you cannot answer, bubble the question up with ask_user, then forward the answer.`,
    ].join("\n");
  }
  return event.result.text;
}

export function formatSubagentList(
  children: ChildSummary[],
  emptyMessage = "No active subagents.",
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
      return `Started subagent ${event.childId}${event.title ? ` "${event.title}"` : ""}.`;
    case "question":
    case "completed":
    case "failed":
    case "timeout":
    case "cancelled":
      return formatChildEvent(event);
    case "needs_answer":
      return [
        "Subagent(s) are waiting for an answer:",
        formatSubagentList(event.children),
        "",
        "Use answer_subagent({ childId, answer }) to reply. If you cannot answer, bubble the question up with ask_user, then forward the answer.",
      ].join("\n");
    case "timeout_wait":
      return [
        "Timed out waiting for a subagent event. Active subagents:",
        formatSubagentList(event.active),
        "",
        "Call wait_subagent again to continue waiting.",
      ].join("\n");
    case "idle":
      return "No active subagents.";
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
