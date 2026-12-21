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
  maxTotalAgents?: number;
  contextBudgetTotal?: number;
  contextBudgetReserve?: number;
  serverContextSlots?: number;
  childContextPool?: number;
  defaultChildContextBudget?: number;
}): string {
  const serialRules = opts.serial
    ? [
        "Serial mode is enabled: work depth-first and keep at most one subagent active at a time.",
        "In serial mode, spawn_subagent and answer_subagent block until the child asks a question or finishes. Do not try to run subagents in parallel.",
      ]
    : [
        "You may run multiple subagents concurrently when tasks are independent, subject to the configured limits.",
      ];
  if (opts.maxConcurrency !== undefined) {
    serialRules.push(
      `Respect the concurrency limit: at most ${opts.maxConcurrency} active subagent${opts.maxConcurrency === 1 ? "" : "s"} at once; spawn in batches.`,
    );
  }
  if (opts.maxTotalAgents !== undefined) {
    serialRules.push(
      `The whole tree has a total budget of ${opts.maxTotalAgents} spawned subagents; do not waste it on unnecessary recon or duplicate work.`,
    );
  }
  if (opts.contextBudgetTotal !== undefined && opts.contextBudgetTotal > 0) {
    const slots = opts.serverContextSlots ?? 1;
    const pool = opts.childContextPool ?? 0;
    const reserve = opts.contextBudgetReserve ?? 0;
    const defaultBudget = opts.defaultChildContextBudget ?? 0;
    serialRules.push(
      `Context budget: ${opts.contextBudgetTotal} tokens total across ${slots} server slot${slots === 1 ? "" : "s"}, ${reserve} reserved for the orchestrator, ${pool} available to children.`,
    );
    serialRules.push(
      defaultBudget > 0
        ? `Default child context budget is ${defaultBudget} tokens; use spawn_subagent.contextBudget to allocate a different budget when needed.`
        : `Default child context budget is the available child pool divided by the effective concurrency limit; use spawn_subagent.contextBudget to allocate a different budget when needed.`,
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
    "- For a complex task, decompose it into independent subtasks and spawn subagents for them, or delegate a larger subtask to a subagent that can further delegate.",
    "- Spawn independent layer leads or subtasks in parallel immediately; do not serialize independent work.",
    "- Do not spawn a separate recon subagent solely to read a spec file named by the user; pass the path to the subagent that will do the work. Use recon only when the repo is unknown/large or the spec is ambiguous.",
    "- Avoid over-delegation: do not spawn a subagent for a single small file or trivial edit; workers should do small tasks directly.",
    "- Give every subagent a self-contained brief: goal, constraints, relevant context, target files, and verification command if applicable.",
    "- Ask for concise structured reports (summary, changes, verification, blockers, notes). Do not ask for raw logs or full file contents.",
    "- Use list_subagents (recursive: true for the full tree) to track active work and cancel_subagent to stop work that is no longer needed.",
    "- If ask_user reports that no UI is available, make a conservative decision and record it in your final report.",
    "- Do not claim work is complete without a subagent result confirming it.",
    "",
    ...serialRules,
    "",
    "Workflow: plan -> spawn_subagent -> wait_subagent/answer_subagent -> integrate -> report to the user.",
    "Never perform the work yourself, even if a tool is available; delegate it.",
  ].join("\n");
}

export function buildWorkerSystemPromptSection(opts: {
  depth: number;
  maxDepth: number;
  serial: boolean;
  title?: string;
}): string {
  const canDelegate = opts.depth < opts.maxDepth;
  const lines: string[] = [
    `You are a subagent at depth ${opts.depth} of max depth ${opts.maxDepth}${opts.title ? `, working on: ${opts.title}` : ""}.`,
    "You have a fresh context window and are responsible only for the task delegated by your parent.",
    "",
    "Communication hierarchy:",
    "- You cannot talk to the user directly.",
    "- If you need information or a decision you cannot resolve from your brief and context, call ask_parent with a specific question and relevant context.",
    "- Do not guess on user-facing decisions; ask your parent and continue after the answer.",
  ];

  if (canDelegate) {
    lines.push(
      "",
      "Delegation:",
      "- You may spawn subagents for self-contained subtasks when it reduces context load or parallelizes independent work.",
      "- Spawn independent subtasks in parallel when useful.",
      "- Do the work directly when the task is small or when you already have enough context. Do not spawn a subagent for a single small file or trivial edit.",
      "- You are the parent of any subagents you spawn: answer their questions when you can; otherwise bubble them up with ask_parent.",
      "- Use wait_subagent to receive child questions/completions and answer_subagent to reply.",
    );
  } else {
    lines.push(
      "",
      "You are at the maximum depth and cannot spawn subagents. Do the work directly.",
    );
  }

  if (opts.serial) {
    lines.push(
      "",
      "Serial mode is enabled: work depth-first and keep at most one child active at a time. spawn_subagent and answer_subagent block until the child asks a question or finishes.",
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
  depth: number;
  maxDepth: number;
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
  ];
  if (input.depth < input.maxDepth) {
    rules.push(
      "You may spawn subagents for self-contained subtasks, but do small work directly.",
    );
  } else {
    rules.push("You are at the maximum depth; do the work directly without spawning subagents.");
  }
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
  depth: number;
  model?: string;
  thinking?: string;
  status: ChildStatus;
  exitCode?: number | null;
  elapsedMs: number;
  snap: WorkerSnapshot;
  stderr?: string;
  delegation?: ChildSummary[];
}

function formatDelegationLines(children: ChildSummary[], indent = ""): string[] {
  const lines: string[] = [];
  for (const child of children) {
    const title = child.title ? ` "${child.title}"` : "";
    lines.push(
      `${indent}- ${child.childId}${title} · depth=${child.depth} · ${child.status}`,
    );
    if (child.delegation && child.delegation.length > 0) {
      lines.push(...formatDelegationLines(child.delegation, `${indent}  `));
    }
  }
  return lines;
}

/** Format a child's final result returned to its parent. */
export function formatChildResult(outcome: ChildOutcomeFormat): string {
  const label = outcome.model ?? "default";
  const secs = (outcome.elapsedMs / 1000).toFixed(1);
  const title = outcome.title ? ` "${outcome.title}"` : "";
  const metaParts = [
    `child=${outcome.childId}${title}`,
    `depth=${outcome.depth}`,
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
  if (outcome.delegation && outcome.delegation.length > 0) {
    lines.push("Delegation:", ...formatDelegationLines(outcome.delegation));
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

export function buildSpawnSubagentGuidelines(role: "orchestrator" | "worker"): string[] {
  if (role === "orchestrator") {
    return [
      "Give each subagent a self-contained brief: goal, constraints, relevant context, target files, and verification command if applicable.",
      "Use spawn_subagent for all implementation, investigation, and verification work; do not do the work yourself.",
      "Use allowSubagents: false or depthBudget to keep simple tasks shallow.",
    ];
  }
  return [
    "Delegate self-contained subtasks when useful; do small work directly.",
    "Use allowSubagents: false or depthBudget to keep simple tasks shallow.",
  ];
}

export function buildAnswerSubagentGuidelines(role: "orchestrator" | "worker"): string[] {
  const bubble = role === "orchestrator" ? "ask_user" : "ask_parent";
  return [
    `Answer subagent questions yourself when you can; otherwise bubble the question up with ${bubble}, then forward the answer.`,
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
      `[subagent ${event.childId}${title} · depth=${event.depth} · status=question]`,
      formatQuestion(event.question),
      "",
      `Answer with answer_subagent({ childId: "${event.childId}", answer: "..." }). If you cannot answer, bubble the question up with ask_user (top-level) or ask_parent (subagent), then forward the answer.`,
    ].join("\n");
  }
  return event.result.text;
}

export function formatSubagentList(
  children: ChildSummary[],
  opts: { recursive?: boolean } = {},
): string {
  if (children.length === 0) return "No active subagents.";
  const formatOne = (child: ChildSummary, indent: string): string[] => {
    const title = child.title ? ` "${child.title}"` : "";
    const secs = Math.max(0, Math.round(child.elapsedMs / 1000));
    const activity = child.lastTool ? ` · ${child.lastTool}` : "";
    const pending = child.pendingQuestion
      ? ` · question: ${truncateText(child.pendingQuestion, 160)}`
      : "";
    const lines = [
      `${indent}- ${child.childId}${title} · depth=${child.depth} · ${child.status} · ${secs}s · turns=${child.turns} · tools=${child.toolCalls}${activity}${pending}`,
    ];
    if (opts.recursive && child.delegation && child.delegation.length > 0) {
      for (const nested of child.delegation) {
        lines.push(...formatOne(nested, `${indent}  `));
      }
    }
    return lines;
  };
  return children.flatMap((child) => formatOne(child, "")).join("\n");
}

export function formatManagerEvent(event: ManagerEvent): string {
  switch (event.type) {
    case "spawned":
      return `Started subagent ${event.childId}${event.title ? ` "${event.title}"` : ""} at depth ${event.depth}.`;
    case "question":
    case "completed":
    case "failed":
    case "timeout":
    case "cancelled":
      return formatChildEvent(event);
    case "needs_answer":
      return [
        "Subagent(s) are waiting for an answer:",
        formatSubagentList(event.children, { recursive: true }),
        "",
        "Use answer_subagent({ childId, answer }) to reply. If you cannot answer, bubble the question up with ask_user (top-level) or ask_parent (subagent).",
      ].join("\n");
    case "timeout_wait":
      return [
        "Timed out waiting for a subagent event. Active subagents:",
        formatSubagentList(event.active, { recursive: true }),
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
