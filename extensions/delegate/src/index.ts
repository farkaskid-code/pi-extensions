/**
 * delegate extension — configurable subagent worker delegation
 *
 * Registers one `delegate` tool that spawns a scoped, headless `pi --mode json`
 * worker process to execute self-contained implementation, refactor, or test
 * chunks, streaming live progress updates and returning a compact summary with
 * touched files and usage stats.
 *
 * - Worker and orchestrator may be the same model (`model: "inherit"`) or
 *   different models (e.g., cloud orchestrator -> local Qwen4 worker).
 * - Configured via `~/.pi/agent/delegate.json` and (for trusted projects)
 *   `<cwd>/.pi/delegate.json`, plus `PI_DELEGATE_*` env overrides.
 * - Recursion is bounded by `maxDepth` via `PI_DELEGATE_DEPTH` /
 *   `PI_DELEGATE_MAX_DEPTH`; leaf workers skip registering the tool entirely
 *   (zero prompt token cost).
 * - Concurrency is bounded by `maxConcurrency` via an abort-aware Semaphore
 *   (default 1 to protect single-slot local KV caches).
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  THINKING_LEVELS,
  isDelegationBlockedByEnv,
  isThinkingLevel,
  parseDepth,
  resolveWorkerModel,
} from "./lib/config.ts";
import { clearConfigCache, loadDelegateConfig } from "./lib/config-io.ts";
import { WorkerEventStream } from "./lib/events.ts";
import {
  DEFAULT_MAX_CONCURRENCY,
  ENV_DEPTH,
  ENV_MAX_DEPTH,
  HEALTH_TIMEOUT_MS,
  KILL_GRACE_MS,
  MAX_STDERR_CHARS,
} from "./lib/limits.ts";
import {
  buildWorkerPrompt,
  formatProgressLine,
  formatWorkerResult,
} from "./lib/prompt.ts";
import { Semaphore } from "./lib/semaphore.ts";

const DelegateParams = Type.Object({
  task: Type.String({
    description:
      "Self-contained brief describing what to implement, fix, or verify, including constraints and expected behavior.",
  }),
  files: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional list of target files or directories to focus on (ideally <= 5 files).",
    }),
  ),
  verify: Type.Optional(
    Type.String({
      description:
        "Optional shell command the worker must run before finishing (e.g. 'npm run check && npm run test').",
    }),
  ),
  thinking: Type.Optional(
    StringEnum(THINKING_LEVELS, {
      description: "Optional thinking level override for the worker (defaults to delegate.json).",
    }),
  ),
});

interface DelegateDetails {
  model?: string;
  thinking: string;
  depth: number;
  status: string;
  turns?: number;
  toolCalls?: number;
  touchedFiles?: string[];
  elapsedMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

function terminateChild(proc: ChildProcess): void {
  if (proc.exitCode !== null || proc.killed) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (proc.exitCode === null) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }, KILL_GRACE_MS);
  timer.unref?.();
}

async function checkHealth(url: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }> {
  const timeoutSignal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  try {
    const res = await fetch(url, { signal: combined });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message || "unreachable" };
  }
}

export default function (pi: ExtensionAPI) {
  // Hard recursion stop at load time: leaf workers skip registering the tool
  // completely so it adds zero prompt tokens inside subagents.
  if (isDelegationBlockedByEnv(process.env)) return;

  const currentDepth = parseDepth(process.env);
  const semaphore = new Semaphore(DEFAULT_MAX_CONCURRENCY);
  const activeChildren = new Set<ChildProcess>();
  let shutdownController = new AbortController();

  pi.on("session_start", () => {
    if (shutdownController.signal.aborted) {
      shutdownController = new AbortController();
    }
    clearConfigCache();
  });

  pi.on("session_shutdown", () => {
    shutdownController.abort();
    clearConfigCache();
    for (const child of activeChildren) {
      terminateChild(child);
    }
    activeChildren.clear();
  });

  pi.registerTool({
    name: "delegate",
    label: "Delegate",
    description:
      "Delegate a well-scoped, self-contained coding, refactoring, or test-writing task to a fresh headless Pi worker process. Returns the worker's summary, touched files, and status.",
    promptSnippet: "Delegate a scoped implementation or test chunk to a fresh headless Pi worker",
    promptGuidelines: [
      "Use delegate for well-scoped, self-contained implementation, refactor, or test chunks (ideally <= 5 files) and inspect the changed files/diff afterward.",
      "Do not use delegate for quick questions, planning, tiny (<15 line) edits, or code reviews — handle those directly.",
    ],
    parameters: DelegateParams,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const task = typeof params.task === "string" ? params.task.trim() : "";
      const fail = (text: string, status = "error", extra?: Partial<DelegateDetails>) => ({
        content: [{ type: "text" as const, text }],
        details: {
          thinking: isThinkingLevel(params.thinking) ? params.thinking : "high",
          depth: currentDepth + 1,
          status,
          ...extra,
        } satisfies DelegateDetails,
      });

      if (!task) return fail("A non-empty `task` description is required.");

      const cfg = await loadDelegateConfig(ctx.cwd, ctx.isProjectTrusted());
      if (currentDepth >= cfg.maxDepth) {
        return fail(
          `Delegation blocked: current depth ${currentDepth} reached maxDepth (${cfg.maxDepth}). Handle this task directly.`,
          "depth_limit",
        );
      }

      const thinking = isThinkingLevel(params.thinking) ? params.thinking : cfg.thinking;
      const workerModel = resolveWorkerModel(cfg.model, ctx.model);
      const combinedSignal = signal
        ? AbortSignal.any([signal, shutdownController.signal])
        : shutdownController.signal;

      if (combinedSignal.aborted) {
        return fail("Delegation aborted.", "aborted", { model: workerModel, thinking });
      }

      // Optional fast pre-flight health check (e.g. local inference server).
      if (cfg.healthUrl) {
        const health = await checkHealth(cfg.healthUrl, combinedSignal);
        if (!health.ok) {
          return fail(
            `Worker server unreachable at ${cfg.healthUrl} (${health.error ?? "offline"}). Handle this task directly.`,
            "offline",
            { model: workerModel, thinking },
          );
        }
      }

      semaphore.setLimit(cfg.maxConcurrency);
      const startedAt = Date.now();
      const wasQueued = semaphore.active >= semaphore.limit;
      if (wasQueued) {
        onUpdate?.({
          content: [
            {
              type: "text",
              text: formatProgressLine(
                workerModel,
                0,
                new WorkerEventStream().snapshot(),
                true,
              ),
            },
          ],
          details: { model: workerModel, thinking, depth: currentDepth + 1, status: "queued" },
        });
      }

      let release: () => void;
      try {
        release = await semaphore.acquire(combinedSignal);
      } catch (err) {
        return fail((err as Error).message, "aborted", { model: workerModel, thinking });
      }

      try {
        const runStart = Date.now();
        const prompt = buildWorkerPrompt({
          task,
          files: params.files,
          verify: params.verify,
        });

        const bin = process.env.PI_DELEGATE_BIN?.trim() || "pi";
        const args = ["--mode", "json", "--no-session", "--offline"];
        if (ctx.isProjectTrusted()) args.push("--approve");
        if (workerModel) args.push("--model", workerModel);
        args.push("--thinking", thinking, "--print", prompt);

        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          [ENV_DEPTH]: String(currentDepth + 1),
          [ENV_MAX_DEPTH]: String(cfg.maxDepth),
        };
        delete childEnv.PI_SESSION_FILE;
        delete childEnv.PI_SESSION_ID;

        const stream = new WorkerEventStream();
        let stderr = "";
        let timedOut = false;
        let aborted = false;
        let lastUpdateAt = 0;

        const emitProgress = (force = false) => {
          const now = Date.now();
          if (!force && now - lastUpdateAt < 400) return;
          lastUpdateAt = now;
          const snap = stream.snapshot();
          onUpdate?.({
            content: [{ type: "text", text: formatProgressLine(workerModel, now - runStart, snap) }],
            details: {
              model: workerModel,
              thinking,
              depth: currentDepth + 1,
              status: "running",
              turns: snap.turns,
              toolCalls: snap.toolCalls,
              touchedFiles: snap.touchedFiles,
              elapsedMs: now - runStart,
              inputTokens: snap.inputTokens,
              outputTokens: snap.outputTokens,
              reasoningTokens: snap.reasoningTokens,
            } satisfies DelegateDetails,
          });
        };

        emitProgress(true);

        const exitCode = await new Promise<number | null>((resolveExit) => {
          let proc: ChildProcess;
          try {
            proc = spawn(bin, args, {
              cwd: ctx.cwd,
              env: childEnv,
              stdio: ["ignore", "pipe", "pipe"],
            });
          } catch (err) {
            stderr = (err as Error).message;
            resolveExit(-1);
            return;
          }

          activeChildren.add(proc);

          const onAbort = () => {
            aborted = true;
            terminateChild(proc);
          };
          combinedSignal.addEventListener("abort", onAbort, { once: true });

          const timeoutTimer = setTimeout(() => {
            timedOut = true;
            terminateChild(proc);
          }, cfg.timeoutMs);
          timeoutTimer.unref?.();

          proc.stdout?.setEncoding("utf8");
          proc.stdout?.on("data", (chunk: string) => {
            if (stream.feed(chunk)) emitProgress();
          });

          proc.stderr?.setEncoding("utf8");
          proc.stderr?.on("data", (chunk: string) => {
            if (stderr.length < MAX_STDERR_CHARS * 2) {
              stderr += chunk;
            }
          });

          const finish = (code: number | null) => {
            clearTimeout(timeoutTimer);
            combinedSignal.removeEventListener("abort", onAbort);
            activeChildren.delete(proc);
            stream.flush();
            resolveExit(code);
          };

          proc.once("error", (err) => {
            stderr = stderr ? `${stderr}\n${err.message}` : err.message;
            finish(-1);
          });
          proc.once("close", (code) => finish(code));
        });

        const elapsedMs = Date.now() - startedAt;
        const snap = stream.snapshot();
        const status = aborted
          ? "aborted"
          : timedOut
            ? "timeout"
            : exitCode === 0 && !snap.errorMessage
              ? "ok"
              : "error";

        const text = formatWorkerResult({
          model: workerModel,
          thinking,
          exitCode,
          timedOut,
          aborted,
          elapsedMs,
          snap,
          stderr,
        });

        return {
          content: [{ type: "text" as const, text }],
          details: {
            model: workerModel,
            thinking,
            depth: currentDepth + 1,
            status,
            turns: snap.turns,
            toolCalls: snap.toolCalls,
            touchedFiles: snap.touchedFiles,
            elapsedMs,
            inputTokens: snap.inputTokens,
            outputTokens: snap.outputTokens,
            reasoningTokens: snap.reasoningTokens,
          } satisfies DelegateDetails,
        };
      } finally {
        release();
      }
    },
  });
}
