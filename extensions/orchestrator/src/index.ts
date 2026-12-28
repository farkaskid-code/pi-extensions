/**
 * orchestrator extension — work orchestrator mode with headless runs
 *
 * Top-level mode:
 * - `/orchestrator on|off|status` and `--orchestrator` toggle a user-facing
 *   orchestrator that never does work directly. Its active tools are only
 *   delegation/communication tools; work tools are blocked by a `tool_call`
 *   guard.
 * - Runs are headless `pi --mode json` processes with isolated contexts
 *   and a parent/run question-bubbling IPC channel.
 *
 * Run mode:
 * - Detected from `PI_ORCHESTRATOR_ROLE=worker` at load time. Runs register
 *   `ask` plus normal work tools.
 *
 * Serial mode:
 * - `serial: true` / `/orchestrator serial on|off` / `--orchestrator-serial`
 *   forces one active run at a time and blocking delegate/reply yield
 *   semantics for single-slot local inference.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  DEFAULT_CONFIG,
  THINKING_LEVELS,
  isThinkingLevel,
  normalizeChildDefaults,
  parseSerialEnv,
  contextWindowForChild,
  resolveChildModel,
  type OrchestratorConfig,
  type SessionChildDefaults,
} from "./lib/config.ts";
import { clearConfigCache, loadOrchestratorConfig } from "./lib/config-io.ts";
import { askParent } from "./lib/ipc.ts";
import {
  ENV_CHILD_GUIDELINES,
  ENV_IPC,
  ENV_ROLE,
  ENV_TITLE,
  ENV_TOKEN,
} from "./lib/limits.ts";
import {
  defaultProfilesPath,
  loadCalibrationProfilesFile,
  parseChildrenCommand,
  resolveProfile,
} from "./lib/profiles.ts";
import { SubagentManager } from "./lib/manager.ts";
import type { ChildResult } from "./lib/types.ts";
import {
  DOCS_DISABLED_PLACEHOLDER,
  buildDelegateGuidelines,
  buildOrchestratorSystemPromptSection,
  buildReplyGuidelines,
  buildWorkerSystemPromptSection,
  clipAnswer,
  formatManagerEvent,
  formatProgressLine,
  formatQuestionForUser,
  formatRunList,
} from "./lib/prompt.ts";

const EXTENSION_PATH = fileURLToPath(import.meta.url);
const MODE_ENTRY_TYPE = "orchestrator-mode";

interface PersistedMode {
  enabled: boolean;
  savedTools?: string[];
  serialOverride?: boolean;
  childDefaults?: SessionChildDefaults;
}

const ORCHESTRATOR_TOOL_NAMES = [
  "delegate",
  "collect",
  "reply",
  "list",
  "stop",
  "ask_user",
];

const WORK_TOOL_NAMES = new Set([
  "read",
  "bash",
  "powershell",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
]);

const DelegateParams = Type.Object({
  task: Type.String({
    description:
      "Self-contained brief describing what the run should do, including constraints and expected behavior.",
  }),
  title: Type.Optional(
    Type.String({ description: "Short label for tracking this run." }),
  ),
  context: Type.Optional(
    Type.String({
      description:
        "Relevant context from the parent's conversation or plan. The run starts with a fresh context window.",
    }),
  ),
  files: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional target files or directories to focus on.",
    }),
  ),
  verify: Type.Optional(
    Type.String({
      description:
        "Optional shell command the run must run before finishing (e.g. 'npm run check && npm run test').",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Optional model override for this run (provider/id or 'inherit').",
    }),
  ),
  thinking: Type.Optional(
    StringEnum(THINKING_LEVELS, {
      description: "Optional thinking level override for this run.",
    }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description:
        "Optional execution timeout for this run in milliseconds (clamped to the configured bounds).",
    }),
  ),
});

const CollectParams = Type.Object({
  runId: Type.Optional(
    Type.String({ description: "Collect from a specific run instead of any active run." }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description: "Optional wait timeout in milliseconds. The run keeps running if this expires.",
    }),
  ),
});

const ReplyParams = Type.Object({
  runId: Type.String({ description: "The run waiting for a reply." }),
  answer: Type.String({ description: "The reply to send to the run." }),
});

const ListParams = Type.Object({});

const StopParams = Type.Object({
  runId: Type.String({ description: "The run to stop." }),
  reason: Type.Optional(Type.String({ description: "Optional reason for stopping." })),
});

const AskUserParams = Type.Object({
  question: Type.String({ description: "The question to ask the user." }),
  context: Type.Optional(
    Type.String({ description: "Relevant context to show the user with the question." }),
  ),
  options: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional choices for the user. If omitted, a free-form answer is requested.",
    }),
  ),
});

const AskParams = Type.Object({
  question: Type.String({ description: "The question to ask your parent." }),
  context: Type.Optional(
    Type.String({ description: "Relevant context for your parent to answer the question." }),
  ),
  options: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional choices the parent can select from.",
    }),
  ),
});

function textResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

function errorResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
    isError: true,
  };
}

function eventIsError(event: { type: string }): boolean {
  return event.type === "failed" || event.type === "timeout";
}

/** Tool result details for a run event, including metrics when the event carries a result. */
function eventDetails(runId: string, event: { type: string; result?: ChildResult }, contextWindow?: number): Record<string, unknown> {
  const details: Record<string, unknown> = { runId, status: event.type };
  const result = event.result;
  if (result) {
    if (result.model) details.model = result.model;
    if (result.modelDisplayName) details.modelDisplayName = result.modelDisplayName;
    if (result.profile) details.profile = result.profile;
    if (result.thinking && (!result.profile || result.profile === "off")) details.thinking = result.thinking;
    details.turns = result.turns;
    details.toolCalls = result.toolCalls;
    details.touchedFiles = result.touchedFiles;
    details.inputTokens = result.inputTokens;
    details.outputTokens = result.outputTokens;
    details.reasoningTokens = result.reasoningTokens;
    details.contextTokens = result.contextTokens;
    details.compactions = result.compactions;
    if (result.lastCompaction) details.lastCompaction = result.lastCompaction;
    if (contextWindow) details.contextWindow = contextWindow;
    details.elapsedMs = result.elapsedMs;
  }
  return details;
}

export default function (pi: ExtensionAPI) {
  const isChild = process.env[ENV_ROLE] === "worker";

  let config: OrchestratorConfig = DEFAULT_CONFIG;
  let manager: SubagentManager | undefined;
  let modeEnabled = false;
  let savedTools: string[] | undefined;
  let serialOverride: boolean | undefined;
  let childDefaults: SessionChildDefaults | undefined;

  function appendPersistedMode(enabled: boolean, savedToolsToSave?: string[]): void {
    pi.appendEntry(MODE_ENTRY_TYPE, {
      enabled,
      ...(savedToolsToSave ? { savedTools: savedToolsToSave } : {}),
      ...(serialOverride !== undefined ? { serialOverride } : {}),
      ...(childDefaults ? { childDefaults } : {}),
    } satisfies PersistedMode);
  }

  async function refreshConfig(ctx: ExtensionContext): Promise<OrchestratorConfig> {
    config = await loadOrchestratorConfig(ctx.cwd, ctx.isProjectTrusted());
    return config;
  }

  /** Human-readable model name for display: the active model's `name` or a
   * registry lookup for explicit specs; falls back to the bare model id. */
  function modelDisplayNameFor(resolved: string | undefined, ctx: ExtensionContext): string | undefined {
    if (!resolved) return undefined;
    const active = ctx.model;
    if (active && (resolved === `${active.provider}/${active.id}` || resolved === active.id)) {
      return active.name || undefined;
    }
    const slash = resolved.lastIndexOf("/");
    if (slash > 0) {
      const found = ctx.modelRegistry.find(resolved.slice(0, slash), resolved.slice(slash + 1));
      if (found?.name) return found.name;
    }
    return slash >= 0 ? resolved.slice(slash + 1) || undefined : resolved;
  }

  function effectiveSerial(cfg: OrchestratorConfig): boolean {
    if (isChild) return parseSerialEnv(process.env) || cfg.serial;
    if (serialOverride !== undefined) return serialOverride;
    if (pi.getFlag("orchestrator-serial") === true) return true;
    return cfg.serial;
  }

  function getManager(ctx: ExtensionContext): SubagentManager {
    if (!manager) {
      manager = new SubagentManager({
        cwd: ctx.cwd,
        projectTrusted: ctx.isProjectTrusted(),
        extensionPath: EXTENSION_PATH,
        getConfig: () => loadOrchestratorConfig(ctx.cwd, ctx.isProjectTrusted()),
        isSerial: () => {
          if (isChild) return parseSerialEnv(process.env) ? true : undefined;
          if (serialOverride !== undefined) return serialOverride;
          if (pi.getFlag("orchestrator-serial") === true) return true;
          return undefined;
        },
        resolveProfile: async (model, profile) => {
          const file = await loadCalibrationProfilesFile(defaultProfilesPath(process.env, ctx.cwd));
          return resolveProfile(file, model, profile);
        },
      });
    }
    return manager;
  }

  function serialStatusLabel(cfg: OrchestratorConfig): string {
    return effectiveSerial(cfg) ? "orchestrator (serial)" : "orchestrator";
  }

  async function enableMode(
    ctx: ExtensionContext,
    opts: { persist?: boolean; savedTools?: string[] } = {},
  ): Promise<void> {
    if (modeEnabled) {
      ctx.ui.notify("orchestrator: already enabled", "info");
      return;
    }
    const cfg = await refreshConfig(ctx);
    savedTools = opts.savedTools ?? pi.getActiveTools();
    modeEnabled = true;
    pi.setActiveTools(ORCHESTRATOR_TOOL_NAMES);
    ctx.ui.setStatus("orchestrator", serialStatusLabel(cfg));
    if (opts.persist !== false) {
      appendPersistedMode(true, savedTools);
    }
    ctx.ui.notify(
      `orchestrator: enabled${effectiveSerial(cfg) ? " (serial)" : ""}. Work tools are disabled; delegate work to runs.`,
      "info",
    );
  }

  async function disableMode(ctx: ExtensionContext): Promise<void> {
    if (!modeEnabled) {
      ctx.ui.notify("orchestrator: already disabled", "info");
      return;
    }
    modeEnabled = false;
    if (manager) {
      await manager.disposeAll();
      manager = undefined;
    }
    if (savedTools) {
      pi.setActiveTools(savedTools);
      savedTools = undefined;
    }
    appendPersistedMode(false);
    ctx.ui.setStatus("orchestrator", undefined);
    ctx.ui.notify("orchestrator: disabled. Previous tools restored.", "info");
  }

  function registerOrchestrationTools(defaultActive: boolean): void {
    pi.registerTool({
      name: "delegate",
      label: "Delegate",
      description:
        "Delegate a headless run with a self-contained brief. Returns a runId immediately, or in serial mode blocks until the run asks a question or finishes.",
      promptSnippet: "Delegate a task to a run",
      promptGuidelines: buildDelegateGuidelines(),
      parameters: DelegateParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        const task = typeof params.task === "string" ? params.task.trim() : "";
        if (!task) {
          return errorResult("A non-empty `task` description is required.", { status: "error" });
        }

        const cfg = await loadOrchestratorConfig(ctx.cwd, ctx.isProjectTrusted());
        const m = getManager(ctx);
        const serial = effectiveSerial(cfg);
        const modelForProgress = resolveChildModel(cfg, childDefaults, params.model, ctx.model);
        const modelDisplayName = modelDisplayNameFor(modelForProgress, ctx);
        const contextWindow = contextWindowForChild(modelForProgress, ctx.model);
        let lastUpdate = 0;
        const onProgress = onUpdate
          ? (snap: Parameters<typeof formatProgressLine>[4], elapsedMs: number, profile?: string) => {
              const now = Date.now();
              if (now - lastUpdate < 400) return;
              lastUpdate = now;
              try {
                onUpdate({
                  content: [
                    {
                      type: "text",
                      text: formatProgressLine(modelForProgress, modelDisplayName, profile, elapsedMs, snap),
                    },
                  ],
                  details: {
                    status: "running",
                    ...(modelForProgress ? { model: modelForProgress } : {}),
                    ...(modelDisplayName ? { modelDisplayName } : {}),
                    ...(profile ? { profile } : {}),
                    turns: snap.turns,
                    toolCalls: snap.toolCalls,
                    inputTokens: snap.inputTokens,
                    outputTokens: snap.outputTokens,
                    reasoningTokens: snap.reasoningTokens,
                    contextTokens: snap.contextTokens,
                    compactions: snap.compactions,
                    ...(snap.lastCompaction ? { lastCompaction: snap.lastCompaction } : {}),
                    ...(contextWindow ? { contextWindow } : {}),
                  },
                });
              } catch {
                // Ignore stale progress updates.
              }
            }
          : undefined;

        try {
          const result = await m.spawn({
            task,
            title: params.title,
            context: params.context,
            files: params.files,
            verify: params.verify,
            model: params.model,
            modelDisplayName,
            thinking: isThinkingLevel(params.thinking) ? params.thinking : undefined,
            timeoutMs: params.timeoutMs,
            signal,
            activeModel: ctx.model,
            parentThinking: ctx.thinkingLevel,
            childDefaults,
            onProgress: serial ? onProgress : undefined,
          });

          if (result.event) {
            const details = eventDetails(result.childId, result.event, contextWindow);
            return eventIsError(result.event)
              ? errorResult(formatManagerEvent(result.event), details)
              : textResult(formatManagerEvent(result.event), details);
          }
          const spawnedLabel = result.modelDisplayName ?? modelDisplayNameFor(result.model, ctx);
          const spawnedCalibration =
            result.profile && result.profile !== "off"
              ? ` · ${result.profile}`
              : result.profile === "off"
                ? ` · off${result.thinking ? ` · ${result.thinking}` : ""}`
                : result.thinking
                  ? ` · ${result.thinking}`
                  : "";
          const spawnedText = spawnedLabel
            ? `Started run ${result.childId}${params.title ? ` "${params.title}"` : ""} (${spawnedLabel}${spawnedCalibration}).`
            : `Started run ${result.childId}${params.title ? ` "${params.title}"` : ""}.`;
          return textResult(spawnedText, {
            runId: result.childId,
            status: "running",
            ...(result.model ? { model: result.model } : {}),
            ...(spawnedLabel ? { modelDisplayName: spawnedLabel } : {}),
            ...(result.profile ? { profile: result.profile } : {}),
            ...(result.thinking && (!result.profile || result.profile === "off") ? { thinking: result.thinking } : {}),
          });
        } catch (err) {
          return errorResult((err as Error).message, {
            status: "error",
          });
        }
      },
    });

    pi.registerTool({
      name: "collect",
      label: "Collect",
      description:
        "Collect the next event from a run: a question, completion, failure, timeout, or needs_answer. Streams active run status while waiting.",
      promptSnippet: "Collect a run's question or completion",
      promptGuidelines: [
        "After delegating runs, call collect to receive their questions and results.",
        "If collect reports needs_answer, call reply or bubble the question up.",
      ],
      parameters: CollectParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        const m = getManager(ctx);
        const interval = onUpdate
          ? setInterval(() => {
              const list = m.list();
              try {
                onUpdate({
                  content: [{ type: "text", text: formatRunList(list) }],
                  details: { status: "waiting", active: list.length },
                });
              } catch {
                // Ignore stale progress updates.
              }
            }, 500)
          : undefined;
        try {
          const event = await m.waitForEvent({
            childId: params.runId,
            timeoutMs: params.timeoutMs,
            signal,
          });
          const runId = params.runId ?? ("childId" in event ? event.childId : undefined);
          const details = runId ? eventDetails(runId, event, m.contextWindowForRun(runId)) : { status: event.type };
          return eventIsError(event)
            ? errorResult(formatManagerEvent(event), details)
            : textResult(formatManagerEvent(event), details);
        } catch (err) {
          return errorResult((err as Error).message, { status: "error" });
        } finally {
          if (interval) clearInterval(interval);
        }
      },
    });

    pi.registerTool({
      name: "reply",
      label: "Reply",
      description:
        "Send a reply to a run that is waiting on a question. In serial mode this blocks until the run asks another question or finishes.",
      promptSnippet: "Reply to a run's pending question",
      promptGuidelines: buildReplyGuidelines(),
      parameters: ReplyParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        const cfg = await loadOrchestratorConfig(ctx.cwd, ctx.isProjectTrusted());
        const serial = effectiveSerial(cfg);
        const m = getManager(ctx);
        const interval =
          onUpdate && serial
            ? setInterval(() => {
                const list = m.list();
                try {
                  onUpdate({
                    content: [{ type: "text", text: formatRunList(list) }],
                    details: { status: "waiting", active: list.length },
                  });
                } catch {
                  // Ignore stale progress updates.
                }
              }, 500)
            : undefined;
        try {
          const result = await m.answer(params.runId, params.answer, {
            wait: serial,
            signal,
          });
          if (result.event) {
            const details = eventDetails(params.runId, result.event, m.contextWindowForRun(params.runId));
            return eventIsError(result.event)
              ? errorResult(formatManagerEvent(result.event), details)
              : textResult(formatManagerEvent(result.event), details);
          }
          return textResult(`Reply delivered to run ${params.runId}.`, {
            runId: params.runId,
            status: "answered",
          });
        } catch (err) {
          return errorResult((err as Error).message, {
            runId: params.runId,
            status: "error",
          });
        } finally {
          if (interval) clearInterval(interval);
        }
      },
    });

    pi.registerTool({
      name: "list",
      label: "List Runs",
      description:
        "List runs with their status, elapsed time, and activity.",
      promptSnippet: "List runs and their status",
      promptGuidelines: [
        "Use list to inspect active and completed runs.",
      ],
      parameters: ListParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const list = getManager(ctx).listAll();
        return textResult(formatRunList(list, "No runs."), {
          count: list.length,
        });
      },
    });

    pi.registerTool({
      name: "stop",
      label: "Stop",
      description: "Stop a run and terminate its process.",
      promptSnippet: "Stop a running run",
      parameters: StopParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const m = getManager(ctx);
          const result = await m.cancel(params.runId, params.reason);
          return textResult(result.text, eventDetails(params.runId, { type: result.status, result }, m.contextWindowForRun(params.runId)));
        } catch (err) {
          return errorResult((err as Error).message, {
            runId: params.runId,
            status: "error",
          });
        }
      },
    });
  }

  if (!isChild) {
    pi.registerFlag("orchestrator", {
      description: "Start in work orchestrator mode",
      type: "boolean",
      default: false,
    });
    pi.registerFlag("orchestrator-serial", {
      description: "Use serial run execution (single-slot local inference)",
      type: "boolean",
      default: false,
    });

    async function showStatus(ctx: ExtensionContext): Promise<void> {
      const cfg = await refreshConfig(ctx);
      const serial = effectiveSerial(cfg);
      const active = manager?.list() ?? [];
      const lines = [
        `orchestrator: ${modeEnabled ? "on" : "off"}`,
        `  serial: ${serial ? "on" : "off"}`,
        `  maxConcurrency: ${serial ? 1 : cfg.maxConcurrency}`,
        `  maxRuns: ${cfg.maxChildren}`,
        `  timeoutMs: ${cfg.timeoutMs}`,
        `  active runs: ${active.length}`,
      ];
      if (childDefaults) {
        const file = await loadCalibrationProfilesFile(defaultProfilesPath(process.env, ctx.cwd));
        const resolved = resolveProfile(file, childDefaults.model, childDefaults.profile);
        const profileLabel =
          childDefaults.profile === null
            ? "off"
            : childDefaults.profile ?? (resolved.profileName ? `default: ${resolved.profileName}` : "none");
        lines.push(`  children: ${childDefaults.model} profile=${profileLabel}${resolved.thinkingLevel ? ` thinking=${resolved.thinkingLevel}` : ""}`);
      } else {
        lines.push("  children: none (config/inherit)");
      }
      if (active.length > 0) lines.push(formatRunList(active));
      ctx.ui.notify(lines.join("\n"), "info");
    }

    pi.registerCommand("orchestrator", {
      description: "Toggle work orchestrator mode (on|off|status|serial on|off|children <model> [profile|off])",
      handler: async (args, ctx) => {
        const raw = args.trim().toLowerCase();
        if (raw === "" || raw === "status") {
          await showStatus(ctx);
          return;
        }
        if (raw.startsWith("children")) {
          const parsed = parseChildrenCommand(args);
          if (parsed.kind === "status") {
            await showStatus(ctx);
            return;
          }
          if (parsed.kind === "clear") {
            childDefaults = undefined;
            appendPersistedMode(modeEnabled, modeEnabled && savedTools ? savedTools : undefined);
            ctx.ui.notify("orchestrator: child defaults cleared (config/inherit).", "info");
            return;
          }
          if (parsed.kind === "set") {
            if (typeof parsed.profile === "string") {
              const file = await loadCalibrationProfilesFile(defaultProfilesPath(process.env, ctx.cwd));
              const resolved = resolveProfile(file, parsed.model, parsed.profile);
              if (resolved.missing) {
                ctx.ui.notify(
                  `orchestrator: profile "${parsed.profile}" not found for ${parsed.model}. Available: ${resolved.available?.join(", ") || "(none)"}`,
                  "warning",
                );
                return;
              }
            }
            childDefaults = parsed.profile === undefined ? { model: parsed.model } : { model: parsed.model, profile: parsed.profile };
            appendPersistedMode(modeEnabled, modeEnabled && savedTools ? savedTools : undefined);
            const profileLabel = parsed.profile === null ? "off" : parsed.profile ?? "default (if any)";
            ctx.ui.notify(`orchestrator: child defaults: ${parsed.model} profile=${profileLabel}`, "info");
            return;
          }
          ctx.ui.notify(parsed.message, "warning");
          return;
        }
        if (raw === "on") {
          await enableMode(ctx);
          return;
        }
        if (raw === "off") {
          await disableMode(ctx);
          return;
        }
        if (raw === "serial on" || raw === "serial off" || raw === "serial") {
          const cfg = await refreshConfig(ctx);
          if (raw === "serial on") serialOverride = true;
          else if (raw === "serial off") serialOverride = false;
          else serialOverride = !effectiveSerial(cfg);
          if (modeEnabled) ctx.ui.setStatus("orchestrator", serialStatusLabel(cfg));
          appendPersistedMode(modeEnabled, modeEnabled && savedTools ? savedTools : undefined);
          ctx.ui.notify(
            `orchestrator: serial ${effectiveSerial(cfg) ? "on" : "off"}`,
            "info",
          );
          return;
        }
        ctx.ui.notify(
          "orchestrator: usage /orchestrator [on|off|status|serial on|off|children <provider/model-id> [profile|off]]",
          "warning",
        );
      },
    });

    registerOrchestrationTools(false);

    pi.registerTool({
      name: "ask_user",
      label: "Ask User",
      description:
        "Ask the user a question when a run's question cannot be answered by the orchestrator. Supports optional choices or a free-form answer.",
      promptSnippet: "Ask the user a question",
      promptGuidelines: [
        "Use ask_user only when neither you nor any parent can answer a run's question from the available context.",
      ],
      parameters: AskUserParams,
      defaultActive: false,
      executionMode: "sequential",
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const question = typeof params.question === "string" ? params.question.trim() : "";
        if (!question) {
          return errorResult("A non-empty `question` is required.", { status: "error" });
        }
        if (!ctx.hasUI) {
          return textResult(
            "No UI is available to ask the user. Proceed with your best judgment or report the blocker.",
            { status: "no_ui" },
          );
        }
        const title = formatQuestionForUser(question, params.context);
        try {
          let answer: string | undefined;
          if (params.options && params.options.length > 0) {
            const other = "Type something...";
            const choice = await ctx.ui.select(title, [...params.options, other]);
            if (choice === other) {
              answer = await ctx.ui.input("Your answer", "Type your answer...");
            } else {
              answer = choice;
            }
          } else {
            answer = await ctx.ui.input(title, "Your answer...");
          }
          if (answer === undefined) {
            return textResult("User cancelled the question.", {
              status: "cancelled",
              answer: null,
            });
          }
          const clipped = clipAnswer(answer);
          return textResult(`User answered: ${clipped}`, {
            status: "answered",
            answer: clipped,
          });
        } catch (err) {
          return errorResult(`Failed to ask user: ${(err as Error).message}`, {
            status: "error",
          });
        }
      },
    });
  } else {
    pi.registerTool({
      name: "ask",
      label: "Ask Parent",
      description:
        "Ask your parent a question and wait for the answer. Use when you need information or a decision you cannot resolve from your brief and context.",
      promptSnippet: "Ask your parent a question",
      promptGuidelines: [
        "Use ask when blocked or when a decision requires information you do not have. Include relevant context and options if applicable.",
      ],
      parameters: AskParams,
      defaultActive: true,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
        const question = typeof params.question === "string" ? params.question.trim() : "";
        if (!question) {
          return errorResult("A non-empty `question` is required.", { status: "error" });
        }
        const address = process.env[ENV_IPC]?.trim();
        const token = process.env[ENV_TOKEN]?.trim();
        if (!address || !token) {
          return errorResult(
            "ask is unavailable: missing orchestrator IPC configuration.",
            { status: "error" },
          );
        }
        try {
          const answer = await askParent({
            address,
            token,
            question,
            context: params.context,
            options: params.options,
            signal,
          });
          const clipped = clipAnswer(answer);
          return textResult(`Parent answered: ${clipped}`, {
            status: "answered",
            answer: clipped,
          });
        } catch (err) {
          return errorResult(
            `ask failed: ${(err as Error).message}. Stop and report the blocker to your parent.`,
            { status: "error" },
          );
        }
      },
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    clearConfigCache();
    if (manager) {
      await manager.disposeAll();
      manager = undefined;
    }
    modeEnabled = false;
    savedTools = undefined;
    serialOverride = undefined;
    childDefaults = undefined;
    if (isChild) return;

    let persisted: PersistedMode | undefined;
    for (const entry of [...ctx.sessionManager.getBranch()].reverse()) {
      if (entry.type === "custom" && entry.customType === MODE_ENTRY_TYPE) {
        const data = entry.data as PersistedMode | undefined;
        if (data && typeof data === "object") persisted = data;
        break;
      }
    }
    if (persisted) {
      if (
        typeof persisted.serialOverride === "boolean" &&
        pi.getFlag("orchestrator-serial") !== true
      ) {
        serialOverride = persisted.serialOverride;
      }
      childDefaults = normalizeChildDefaults(persisted.childDefaults);
      if (persisted.enabled) {
        const restoredTools = Array.isArray(persisted.savedTools)
          ? persisted.savedTools.filter((name): name is string => typeof name === "string")
          : undefined;
        await enableMode(ctx, { persist: false, savedTools: restoredTools });
        return;
      }
    }

    const cfg = await refreshConfig(ctx);
    if (pi.getFlag("orchestrator") === true || cfg.defaultEnabled) {
      await enableMode(ctx);
    }
  });

  pi.on("session_shutdown", async () => {
    if (manager) {
      await manager.disposeAll();
      manager = undefined;
    }
    childDefaults = undefined;
    clearConfigCache();
  });

  pi.on("before_agent_start", (event) => {
    if (isChild) {
      event.systemPromptOptions.sections.docs = DOCS_DISABLED_PLACEHOLDER;
      event.systemPromptOptions.sections.orchestrator = buildWorkerSystemPromptSection({
        serial: parseSerialEnv(process.env),
        title: process.env[ENV_TITLE],
      });
      const guidelines = process.env[ENV_CHILD_GUIDELINES]?.trim();
      if (guidelines) event.systemPromptOptions.sections.guidelines = guidelines;
      return;
    }
    if (modeEnabled) {
      const serial = effectiveSerial(config);
      event.systemPromptOptions.sections.orchestrator =
        buildOrchestratorSystemPromptSection({
          serial,
          maxConcurrency: serial ? 1 : config.maxConcurrency,
          maxRuns: config.maxChildren,
        });
    }
  });

  pi.on("tool_call", (event) => {
    if (isChild || !modeEnabled) return undefined;
    if (ORCHESTRATOR_TOOL_NAMES.includes(event.toolName)) return undefined;
    if (WORK_TOOL_NAMES.has(event.toolName)) {
      return {
        block: true,
        reason:
          "Orchestrator mode: do not perform work directly. Delegate it to a run with delegate.",
      };
    }
    return {
      block: true,
      reason: `Orchestrator mode: tool "${event.toolName}" is disabled. Use only orchestration tools and delegate work to runs.`,
    };
  });
}
