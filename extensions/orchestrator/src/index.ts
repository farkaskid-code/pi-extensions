/**
 * orchestrator extension — work orchestrator mode with headless subagents
 *
 * Top-level mode:
 * - `/orchestrator on|off|status` and `--orchestrator` toggle a user-facing
 *   orchestrator that never does work directly. Its active tools are only
 *   delegation/communication tools; work tools are blocked by a `tool_call`
 *   guard.
 * - Subagents are headless `pi --mode json` processes with isolated contexts
 *   and a parent/child question-bubbling IPC channel.
 *
 * Child mode:
 * - Detected from `PI_ORCHESTRATOR_ROLE=worker` at load time. Children register
 *   `ask_parent` plus normal work tools.
 *
 * Serial mode:
 * - `serial: true` / `/orchestrator serial on|off` / `--orchestrator-serial`
 *   forces one active child per agent and blocking spawn/answer yield
 *   semantics for single-slot local inference.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  DEFAULT_CONFIG,
  THINKING_LEVELS,
  isThinkingLevel,
  parseSerialEnv,
  resolveModelForChild,
  type OrchestratorConfig,
} from "./lib/config.ts";
import { clearConfigCache, loadOrchestratorConfig } from "./lib/config-io.ts";
import { askParent } from "./lib/ipc.ts";
import {
  ENV_IPC,
  ENV_ROLE,
  ENV_TITLE,
  ENV_TOKEN,
} from "./lib/limits.ts";
import { SubagentManager } from "./lib/manager.ts";
import {
  DOCS_DISABLED_PLACEHOLDER,
  buildAnswerSubagentGuidelines,
  buildOrchestratorSystemPromptSection,
  buildSpawnSubagentGuidelines,
  buildWorkerSystemPromptSection,
  clipAnswer,
  formatManagerEvent,
  formatProgressLine,
  formatQuestionForUser,
  formatSubagentList,
} from "./lib/prompt.ts";

const EXTENSION_PATH = fileURLToPath(import.meta.url);
const MODE_ENTRY_TYPE = "orchestrator-mode";

interface PersistedMode {
  enabled: boolean;
  savedTools?: string[];
  serialOverride?: boolean;
}

const ORCHESTRATOR_TOOL_NAMES = [
  "spawn_subagent",
  "wait_subagent",
  "answer_subagent",
  "list_subagents",
  "cancel_subagent",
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

const SpawnSubagentParams = Type.Object({
  task: Type.String({
    description:
      "Self-contained brief describing what the subagent should do, including constraints and expected behavior.",
  }),
  title: Type.Optional(
    Type.String({ description: "Short label for tracking this subagent." }),
  ),
  context: Type.Optional(
    Type.String({
      description:
        "Relevant context from the parent's conversation or plan. The child starts with a fresh context window.",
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
        "Optional shell command the subagent must run before finishing (e.g. 'npm run check && npm run test').",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Optional model override for this child (provider/id or 'inherit').",
    }),
  ),
  thinking: Type.Optional(
    StringEnum(THINKING_LEVELS, {
      description: "Optional thinking level override for this child.",
    }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description:
        "Optional execution timeout for this child in milliseconds (clamped to the configured bounds).",
    }),
  ),
});

const WaitSubagentParams = Type.Object({
  childId: Type.Optional(
    Type.String({ description: "Wait for a specific subagent instead of any active subagent." }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({
      description: "Optional wait timeout in milliseconds. The subagent keeps running if this expires.",
    }),
  ),
});

const AnswerSubagentParams = Type.Object({
  childId: Type.String({ description: "The subagent waiting for an answer." }),
  answer: Type.String({ description: "The answer to send to the subagent." }),
});

const ListSubagentsParams = Type.Object({});

const CancelSubagentParams = Type.Object({
  childId: Type.String({ description: "The subagent to cancel." }),
  reason: Type.Optional(Type.String({ description: "Optional cancellation reason." })),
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

const AskParentParams = Type.Object({
  question: Type.String({ description: "The question to ask the parent agent." }),
  context: Type.Optional(
    Type.String({ description: "Relevant context for the parent to answer the question." }),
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

export default function (pi: ExtensionAPI) {
  const isChild = process.env[ENV_ROLE] === "worker";

  let config: OrchestratorConfig = DEFAULT_CONFIG;
  let manager: SubagentManager | undefined;
  let modeEnabled = false;
  let savedTools: string[] | undefined;
  let serialOverride: boolean | undefined;

  async function refreshConfig(ctx: ExtensionContext): Promise<OrchestratorConfig> {
    config = await loadOrchestratorConfig(ctx.cwd, ctx.isProjectTrusted());
    return config;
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
      pi.appendEntry(MODE_ENTRY_TYPE, {
        enabled: true,
        savedTools,
        serialOverride,
      } satisfies PersistedMode);
    }
    ctx.ui.notify(
      `orchestrator: enabled${effectiveSerial(cfg) ? " (serial)" : ""}. Work tools are disabled; delegate work to subagents.`,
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
    pi.appendEntry(MODE_ENTRY_TYPE, {
      enabled: false,
      serialOverride,
    } satisfies PersistedMode);
    ctx.ui.setStatus("orchestrator", undefined);
    ctx.ui.notify("orchestrator: disabled. Previous tools restored.", "info");
  }

  function registerOrchestrationTools(defaultActive: boolean): void {
    pi.registerTool({
      name: "spawn_subagent",
      label: "Spawn Subagent",
      description:
        "Start a headless subagent with a self-contained brief. Returns a childId immediately, or in serial mode blocks until the child asks a question or finishes.",
      promptSnippet: "Spawn a subagent to perform a delegated task",
      promptGuidelines: buildSpawnSubagentGuidelines(),
      parameters: SpawnSubagentParams,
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
        const modelForProgress = resolveModelForChild(cfg, params.model, ctx.model);
        let lastUpdate = 0;
        const onProgress = onUpdate
          ? (snap: Parameters<typeof formatProgressLine>[2], elapsedMs: number) => {
              const now = Date.now();
              if (now - lastUpdate < 400) return;
              lastUpdate = now;
              try {
                onUpdate({
                  content: [
                    {
                      type: "text",
                      text: formatProgressLine(modelForProgress, elapsedMs, snap),
                    },
                  ],
                  details: { status: "running" },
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
            thinking: isThinkingLevel(params.thinking) ? params.thinking : undefined,
            timeoutMs: params.timeoutMs,
            signal,
            activeModel: ctx.model,
            parentThinking: ctx.thinkingLevel,
            onProgress: serial ? onProgress : undefined,
          });

          if (result.event) {
            const details = {
              childId: result.childId,
              status: result.event.type,
            };
            return eventIsError(result.event)
              ? errorResult(formatManagerEvent(result.event), details)
              : textResult(formatManagerEvent(result.event), details);
          }
          return textResult(
            formatManagerEvent({
              type: "spawned",
              childId: result.childId,
              title: params.title,
            }),
            { childId: result.childId, status: "running" },
          );
        } catch (err) {
          return errorResult((err as Error).message, {
            status: "error",
          });
        }
      },
    });

    pi.registerTool({
      name: "wait_subagent",
      label: "Wait Subagent",
      description:
        "Wait for the next event from a subagent: a question, completion, failure, timeout, or needs_answer. Streams active subagent status while waiting.",
      promptSnippet: "Wait for a subagent question or completion",
      promptGuidelines: [
        "After spawning subagents, call wait_subagent to receive their questions and results.",
        "If wait_subagent reports needs_answer, call answer_subagent or bubble the question up.",
      ],
      parameters: WaitSubagentParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        const m = getManager(ctx);
        const interval = onUpdate
          ? setInterval(() => {
              const list = m.list();
              try {
                onUpdate({
                  content: [{ type: "text", text: formatSubagentList(list) }],
                  details: { status: "waiting", active: list.length },
                });
              } catch {
                // Ignore stale progress updates.
              }
            }, 500)
          : undefined;
        try {
          const event = await m.waitForEvent({
            childId: params.childId,
            timeoutMs: params.timeoutMs,
            signal,
          });
          const details = {
            status: event.type,
            ...(params.childId ? { childId: params.childId } : {}),
          };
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
      name: "answer_subagent",
      label: "Answer Subagent",
      description:
        "Send an answer to a subagent that is waiting on a question. In serial mode this blocks until the child asks another question or finishes.",
      promptSnippet: "Answer a subagent's pending question",
      promptGuidelines: buildAnswerSubagentGuidelines(),
      parameters: AnswerSubagentParams,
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
                    content: [{ type: "text", text: formatSubagentList(list) }],
                    details: { status: "waiting", active: list.length },
                  });
                } catch {
                  // Ignore stale progress updates.
                }
              }, 500)
            : undefined;
        try {
          const result = await m.answer(params.childId, params.answer, {
            wait: serial,
            signal,
          });
          if (result.event) {
            const details = {
              childId: params.childId,
              status: result.event.type,
            };
            return eventIsError(result.event)
              ? errorResult(formatManagerEvent(result.event), details)
              : textResult(formatManagerEvent(result.event), details);
          }
          return textResult(`Answer delivered to subagent ${params.childId}.`, {
            childId: params.childId,
            status: "answered",
          });
        } catch (err) {
          return errorResult((err as Error).message, {
            childId: params.childId,
            status: "error",
          });
        } finally {
          if (interval) clearInterval(interval);
        }
      },
    });

    pi.registerTool({
      name: "list_subagents",
      label: "List Subagents",
      description:
        "List subagents with their status, elapsed time, and activity.",
      promptSnippet: "List subagents and their status",
      promptGuidelines: [
        "Use list_subagents to inspect active and completed subagents.",
      ],
      parameters: ListSubagentsParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const list = getManager(ctx).listAll();
        return textResult(formatSubagentList(list, "No subagents."), {
          count: list.length,
        });
      },
    });

    pi.registerTool({
      name: "cancel_subagent",
      label: "Cancel Subagent",
      description: "Cancel a subagent and terminate its process.",
      promptSnippet: "Cancel a running subagent",
      parameters: CancelSubagentParams,
      defaultActive,
      executionMode: "sequential",
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const result = await getManager(ctx).cancel(params.childId, params.reason);
          return textResult(result.text, {
            childId: params.childId,
            status: result.status,
          });
        } catch (err) {
          return errorResult((err as Error).message, {
            childId: params.childId,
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
      description: "Use serial subagent execution (single-slot local inference)",
      type: "boolean",
      default: false,
    });

    pi.registerCommand("orchestrator", {
      description: "Toggle work orchestrator mode (on|off|status|serial on|off)",
      handler: async (args, ctx) => {
        const raw = args.trim().toLowerCase();
        if (raw === "" || raw === "status") {
          const cfg = await refreshConfig(ctx);
          const serial = effectiveSerial(cfg);
          const active = manager?.list() ?? [];
          const lines = [
            `orchestrator: ${modeEnabled ? "on" : "off"}`,
            `  serial: ${serial ? "on" : "off"}`,
            `  maxConcurrency: ${serial ? 1 : cfg.maxConcurrency}`,
            `  maxChildren: ${cfg.maxChildren}`,
            `  timeoutMs: ${cfg.timeoutMs}`,
            `  active subagents: ${active.length}`,
          ];
          if (active.length > 0) lines.push(formatSubagentList(active));
          ctx.ui.notify(lines.join("\n"), "info");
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
          pi.appendEntry(MODE_ENTRY_TYPE, {
            enabled: modeEnabled,
            ...(modeEnabled && savedTools ? { savedTools } : {}),
            serialOverride,
          } satisfies PersistedMode);
          ctx.ui.notify(
            `orchestrator: serial ${effectiveSerial(cfg) ? "on" : "off"}`,
            "info",
          );
          return;
        }
        ctx.ui.notify(
          "orchestrator: usage /orchestrator [on|off|status|serial on|off]",
          "warning",
        );
      },
    });

    registerOrchestrationTools(false);

    pi.registerTool({
      name: "ask_user",
      label: "Ask User",
      description:
        "Ask the user a question when a subagent's question cannot be answered by the orchestrator. Supports optional choices or a free-form answer.",
      promptSnippet: "Ask the user a question",
      promptGuidelines: [
        "Use ask_user only when neither you nor any parent agent can answer a subagent's question from the available context.",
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
      name: "ask_parent",
      label: "Ask Parent",
      description:
        "Ask your parent agent a question and wait for the answer. Use when you need information or a decision you cannot resolve from your brief and context.",
      promptSnippet: "Ask the parent agent a question",
      promptGuidelines: [
        "Use ask_parent when blocked or when a decision requires information you do not have. Include relevant context and options if applicable.",
      ],
      parameters: AskParentParams,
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
            "ask_parent is unavailable: missing orchestrator IPC configuration.",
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
            `ask_parent failed: ${(err as Error).message}. Stop and report the blocker to your parent.`,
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
    clearConfigCache();
  });

  pi.on("before_agent_start", (event) => {
    if (isChild) {
      event.systemPromptOptions.sections.docs = DOCS_DISABLED_PLACEHOLDER;
      event.systemPromptOptions.sections.orchestrator = buildWorkerSystemPromptSection({
        serial: parseSerialEnv(process.env),
        title: process.env[ENV_TITLE],
      });
      return;
    }
    if (modeEnabled) {
      const serial = effectiveSerial(config);
      event.systemPromptOptions.sections.orchestrator =
        buildOrchestratorSystemPromptSection({
          serial,
          maxConcurrency: serial ? 1 : config.maxConcurrency,
          maxChildren: config.maxChildren,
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
          "Orchestrator mode: do not perform work directly. Delegate it to a subagent with spawn_subagent.",
      };
    }
    return {
      block: true,
      reason: `Orchestrator mode: tool "${event.toolName}" is disabled. Use only orchestration tools and delegate work to subagents.`,
    };
  });
}
