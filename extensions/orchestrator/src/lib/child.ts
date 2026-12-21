/**
 * ChildAgent: one headless Pi subagent process plus its parent-side IPC server,
 * event stream, timeout, and question/answer state.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ThinkingLevel } from "./config.ts";
import { WorkerEventStream, type WorkerSnapshot } from "./events.ts";
import {
  ENV_CHILD_ID,
  ENV_DEPTH,
  ENV_IPC,
  ENV_MAX_DEPTH,
  ENV_ROLE,
  ENV_SERIAL,
  ENV_TITLE,
  ENV_TOKEN,
  ENV_BIN,
  CANCEL_GRACE_MS,
  KILL_GRACE_MS,
  MAX_STDERR_CHARS,
} from "./limits.ts";
import {
  startQuestionServer,
  type QuestionPayload,
  type QuestionServer,
} from "./ipc.ts";
import { prepareChildAgentDir } from "./agent-dir.ts";
import { buildChildPrompt, formatChildResult } from "./prompt.ts";
import type {
  ChildEvent,
  ChildQuestion,
  ChildResult,
  ChildStatus,
  ChildSummary,
} from "./types.ts";


export interface ChildAgentOptions {
  childId: string;
  title?: string;
  depth: number;
  maxDepth: number;
  serial: boolean;
  task: string;
  context?: string;
  files?: string[];
  verify?: string;
  model?: string;
  thinking?: ThinkingLevel;
  contextBudget?: number;
  modelContextWindow?: number;
  modelKey?: string;
  cwd: string;
  projectTrusted: boolean;
  timeoutMs: number;
  extensionPath: string;
  childExtensions?: string[];
  debugDir?: string;
  onEvent: (event: ChildEvent) => void;
  onProgress?: (snapshot: WorkerSnapshot, elapsedMs: number) => void;
}

function isProcessExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function collectActiveDescendantPids(
  children: ChildSummary[] | undefined,
  out = new Set<number>(),
): Set<number> {
  if (!children) return out;
  for (const child of children) {
    if (
      (child.status === "running" || child.status === "waiting_for_answer") &&
      typeof child.pid === "number" &&
      child.pid > 0
    ) {
      out.add(child.pid);
    }
    collectActiveDescendantPids(child.delegation, out);
  }
  return out;
}

function signalPid(pid: number, signal: NodeJS.Signals, detached: boolean): void {
  try {
    if (detached && process.platform !== "win32") {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
  } catch {
    // Process already gone.
  }
}

function terminateProcess(
  proc: ChildProcess,
  detached: boolean,
  descendantPids: number[] = [],
): void {
  if (isProcessExited(proc) || proc.killed) return;
  const send = (signal: NodeJS.Signals) => {
    if (proc.pid) signalPid(proc.pid, signal, detached);
    for (const pid of descendantPids) {
      if (isPidAlive(pid)) signalPid(pid, signal, detached);
    }
  };
  send("SIGTERM");
  const timer = setTimeout(() => {
    if (!isProcessExited(proc) && proc.pid) {
      signalPid(proc.pid, "SIGKILL", detached);
    }
    for (const pid of descendantPids) {
      if (isPidAlive(pid)) signalPid(pid, "SIGKILL", detached);
    }
  }, KILL_GRACE_MS);
  timer.unref?.();
}

export class ChildAgent {
  readonly childId: string;
  private readonly options: ChildAgentOptions;
  private status: ChildStatus = "running";
  private proc: ChildProcess | undefined;
  private detached = false;
  private server: QuestionServer | undefined;
  private readonly stream = new WorkerEventStream();
  private stderr = "";
  private readonly startedAt = Date.now();
  private readonly pendingQuestions = new Map<string, ChildQuestion>();
  private timeoutRemainingMs: number;
  private timeoutStartedAt: number | undefined;
  private timeoutTimer: NodeJS.Timeout | undefined;
  private timedOut = false;
  private cancelled = false;
  private finished = false;
  private lastProgressAt = 0;
  private delegationSummary: ChildSummary[] | undefined;
  private onProgress: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined;
  private cancelTimer: NodeJS.Timeout | undefined;
  private debugOut: WriteStream | undefined;
  private debugErr: WriteStream | undefined;
  private debugEvents: WriteStream | undefined;
  private cleanupAgentDir: (() => Promise<void>) | undefined;
  private resolveTerminal!: (result: ChildResult) => void;
  private readonly terminalPromise: Promise<ChildResult>;

  constructor(options: ChildAgentOptions) {
    this.options = options;
    this.childId = options.childId;
    this.onProgress = options.onProgress;
    this.timeoutRemainingMs = options.timeoutMs;
    this.terminalPromise = new Promise<ChildResult>((resolve) => {
      this.resolveTerminal = resolve;
    });
  }

  get terminal(): Promise<ChildResult> {
    return this.terminalPromise;
  }

  getStatus(): ChildStatus {
    return this.status;
  }

  setProgressCallback(
    callback: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined,
  ): void {
    this.onProgress = callback;
  }

  getPendingQuestions(): ChildQuestion[] {
    return [...this.pendingQuestions.values()];
  }

  hasPendingQuestion(): boolean {
    return this.pendingQuestions.size > 0;
  }

  getSnapshot(): WorkerSnapshot {
    return this.stream.snapshot();
  }

  getElapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  getSummary(): ChildSummary {
    const snap = this.stream.snapshot();
    const pending = this.pendingQuestions.values().next().value as ChildQuestion | undefined;
    return {
      childId: this.options.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      status: this.status,
      elapsedMs: this.getElapsedMs(),
      turns: snap.turns,
      toolCalls: snap.toolCalls,
      ...(snap.lastTool ? { lastTool: snap.lastTool } : {}),
      ...(pending ? { pendingQuestion: pending.question } : {}),
      ...(this.proc?.pid ? { pid: this.proc.pid } : {}),
      ...(this.delegationSummary ? { delegation: this.delegationSummary } : {}),
    };
  }

  async start(): Promise<void> {
    const token = randomBytes(16).toString("hex");
    this.server = await startQuestionServer({
      token,
      onQuestion: (question) => this.handleQuestion(question),
      onSummary: (children) => {
        this.delegationSummary = children;
      },
    });
    if (this.finished || this.cancelled) {
      await this.server.close().catch(() => {});
      return;
    }

    try {
      const prompt = buildChildPrompt({
        task: this.options.task,
        context: this.options.context,
        files: this.options.files,
        verify: this.options.verify,
        depth: this.options.depth,
        maxDepth: this.options.maxDepth,
      });

      const args = [
        "--mode",
        "json",
        "--no-session",
        "--offline",
        "--no-extensions",
        "-e",
        this.options.extensionPath,
      ];
      for (const ext of this.options.childExtensions ?? []) {
        args.push("-e", ext);
      }
      if (this.options.projectTrusted) args.push("--approve");
      if (this.options.model) args.push("--model", this.options.model);
      if (this.options.thinking) args.push("--thinking", this.options.thinking);

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        [ENV_ROLE]: "worker",
        [ENV_DEPTH]: String(this.options.depth),
        [ENV_MAX_DEPTH]: String(this.options.maxDepth),
        [ENV_SERIAL]: this.options.serial ? "1" : "0",
        [ENV_CHILD_ID]: this.options.childId,
        [ENV_IPC]: this.server.address,
        [ENV_TOKEN]: token,
      };
      if (this.options.title) childEnv[ENV_TITLE] = this.options.title;
      else delete childEnv[ENV_TITLE];
      delete childEnv.PI_SESSION_FILE;
      delete childEnv.PI_SESSION_ID;

      if (
        this.options.contextBudget &&
        this.options.modelContextWindow &&
        this.options.modelKey
      ) {
        const prepared = await prepareChildAgentDir({
          childId: this.options.childId,
          contextBudget: this.options.contextBudget,
          modelContextWindow: this.options.modelContextWindow,
          modelKey: this.options.modelKey,
        });
        if (prepared) {
          this.cleanupAgentDir = prepared.cleanup;
          args.push("--agent-dir", prepared.dir);
          childEnv.PI_CODING_AGENT_DIR = prepared.dir;
        }
      }

      args.push("--print", "--", prompt);

      const bin = process.env[ENV_BIN]?.trim() || "pi";
      this.detached = process.platform !== "win32";

      await this.setupDebug(args, childEnv, token);
      if (this.finished || this.cancelled) {
        this.closeDebug();
        await this.cleanupAgentDirNow();
        await this.server.close().catch(() => {});
        return;
      }

      let proc: ChildProcess;
      try {
        proc = spawn(bin, args, {
          cwd: this.options.cwd,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"],
          detached: this.detached,
        });
      } catch (err) {
        this.stderr = (err as Error).message;
        throw err;
      }

      this.proc = proc;
      proc.stdout?.setEncoding("utf8");
      proc.stdout?.on("data", (chunk: string) => {
        this.debugOut?.write(chunk);
        if (this.stream.feed(chunk)) this.emitProgress();
      });

      proc.stderr?.setEncoding("utf8");
      proc.stderr?.on("data", (chunk: string) => {
        this.debugErr?.write(chunk);
        if (this.stderr.length < MAX_STDERR_CHARS * 2) this.stderr += chunk;
      });

      proc.once("close", (code) => {
        this.stream.flush();
        this.finishFromExit(code);
      });

      const spawned = new Promise<void>((resolve, reject) => {
        proc.once("spawn", () => resolve());
        proc.once("error", (err) => reject(err));
      });
      try {
        await spawned;
      } catch (err) {
        this.stderr = this.stderr ? `${this.stderr}\n${(err as Error).message}` : (err as Error).message;
        this.finish("failed", -1);
        throw err;
      }

      if (this.finished || this.cancelled) return;

      proc.on("error", (err) => {
        this.stderr = this.stderr ? `${this.stderr}\n${err.message}` : err.message;
        this.finish("failed", -1);
      });
      this.startTimeout();
    } catch (err) {
      await this.server?.close().catch(() => {});
      this.closeDebug();
      await this.cleanupAgentDirNow();
      throw err;
    }
  }

  answer(questionId: string | undefined, answer: string): boolean {
    if (this.finished || this.timedOut || this.cancelled || !this.server) return false;
    let id = questionId;
    if (!id) {
      if (this.pendingQuestions.size !== 1) return false;
      id = this.pendingQuestions.keys().next().value as string;
    }
    if (!this.pendingQuestions.has(id)) return false;
    if (!this.server.sendAnswer(id, answer)) return false;
    this.debugEvent({ type: "answer", questionId: id, answer });
    this.pendingQuestions.delete(id);
    if (this.pendingQuestions.size === 0) {
      this.status = "running";
      this.resumeTimeout();
    }
    return true;
  }

  async cancel(reason?: string): Promise<ChildResult> {
    if (this.finished) return this.terminalPromise;
    this.cancelled = true;
    this.debugEvent({ type: "cancel", reason });
    this.server?.sendCancel(reason);
    if (this.proc && !isProcessExited(this.proc)) {
      // Give the child a short grace period to exit after the IPC cancel,
      // then escalate to SIGTERM/SIGKILL.
      if (this.cancelTimer) {
        clearTimeout(this.cancelTimer);
        this.cancelTimer = undefined;
      }
      const proc = this.proc;
      const descendantPids = [...collectActiveDescendantPids(this.delegationSummary)];
      this.cancelTimer = setTimeout(() => {
        this.cancelTimer = undefined;
        if (!this.finished && !isProcessExited(proc)) {
          terminateProcess(proc, this.detached, descendantPids);
        }
      }, CANCEL_GRACE_MS);
      this.cancelTimer.unref?.();
    } else {
      this.finish("cancelled", this.proc?.exitCode ?? null);
    }
    return this.terminalPromise;
  }

  async dispose(): Promise<void> {
    if (!this.finished) {
      await this.cancel("Parent disposed subagent");
    }
    await this.server?.close().catch(() => {});
  }

  private handleQuestion(payload: QuestionPayload): void {
    if (this.finished || this.timedOut || this.cancelled) return;
    const question: ChildQuestion = {
      id: payload.id,
      question: payload.question,
      ...(payload.context ? { context: payload.context } : {}),
      ...(payload.options ? { options: payload.options } : {}),
    };
    this.pendingQuestions.set(question.id, question);
    this.status = "waiting_for_answer";
    this.pauseTimeout();
    this.debugEvent({
      type: "question",
      questionId: question.id,
      question: question.question,
      context: question.context,
      options: question.options,
    });
    this.options.onEvent({
      type: "question",
      childId: this.options.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      question,
    });
  }

  private emitProgress(): void {
    if (this.finished || !this.onProgress) return;
    const now = Date.now();
    if (now - this.lastProgressAt < 400) return;
    this.lastProgressAt = now;
    try {
      this.onProgress(this.stream.snapshot(), this.getElapsedMs());
    } catch {
      // Progress callbacks must never break the child lifecycle.
    }
  }

  private startTimeout(): void {
    if (this.finished) return;
    if (this.timeoutRemainingMs <= 0) {
      this.triggerTimeout();
      return;
    }
    this.timeoutStartedAt = Date.now();
    this.timeoutTimer = setTimeout(() => {
      this.timeoutTimer = undefined;
      this.timeoutStartedAt = undefined;
      this.timeoutRemainingMs = 0;
      this.triggerTimeout();
    }, this.timeoutRemainingMs);
    this.timeoutTimer.unref?.();
  }

  private pauseTimeout(): void {
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
    }
    if (this.timeoutStartedAt !== undefined) {
      this.timeoutRemainingMs = Math.max(
        0,
        this.timeoutRemainingMs - (Date.now() - this.timeoutStartedAt),
      );
      this.timeoutStartedAt = undefined;
    }
  }

  private resumeTimeout(): void {
    if (this.finished) return;
    this.startTimeout();
  }

  private triggerTimeout(): void {
    if (this.finished || this.timedOut) return;
    this.timedOut = true;
    this.status = "timeout";
    this.debugEvent({ type: "timeout" });
    if (this.proc && !isProcessExited(this.proc)) {
      terminateProcess(
        this.proc,
        this.detached,
        [...collectActiveDescendantPids(this.delegationSummary)],
      );
    } else {
      this.finish("timeout", this.proc?.exitCode ?? null);
    }
  }

  private async setupDebug(
    args: string[],
    childEnv: NodeJS.ProcessEnv,
    token: string,
  ): Promise<void> {
    const dir = this.options.debugDir?.trim();
    if (!dir) return;
    try {
      await mkdir(dir, { recursive: true });
      const safeId = this.options.childId.replace(/[^A-Za-z0-9._-]/g, "_");
      const meta = {
        childId: this.options.childId,
        title: this.options.title,
        depth: this.options.depth,
        maxDepth: this.options.maxDepth,
        serial: this.options.serial,
        model: this.options.model,
        thinking: this.options.thinking,
        cwd: this.options.cwd,
        args,
        env: {
          [ENV_DEPTH]: childEnv[ENV_DEPTH],
          [ENV_MAX_DEPTH]: childEnv[ENV_MAX_DEPTH],
          [ENV_SERIAL]: childEnv[ENV_SERIAL],
          [ENV_CHILD_ID]: childEnv[ENV_CHILD_ID],
          [ENV_IPC]: childEnv[ENV_IPC],
          [ENV_TOKEN]: token ? "[redacted]" : undefined,
        },
      };
      await writeFile(join(dir, `${safeId}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
      this.debugOut = createWriteStream(join(dir, `${safeId}.jsonl`));
      this.debugErr = createWriteStream(join(dir, `${safeId}.stderr`));
      this.debugEvents = createWriteStream(join(dir, `${safeId}.events.jsonl`));
      this.debugOut.on("error", () => {});
      this.debugErr.on("error", () => {});
      this.debugEvents.on("error", () => {});
      this.debugEvent({
        type: "spawn",
        childId: this.options.childId,
        depth: this.options.depth,
        title: this.options.title,
        model: this.options.model,
        thinking: this.options.thinking,
      });
    } catch {
      this.debugOut = undefined;
      this.debugErr = undefined;
      this.debugEvents = undefined;
    }
  }

  private debugEvent(event: Record<string, unknown>): void {
    if (!this.debugEvents) return;
    try {
      this.debugEvents.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`);
    } catch {
      // Debug logging must never break orchestration.
    }
  }

  private async cleanupAgentDirNow(): Promise<void> {
    const cleanup = this.cleanupAgentDir;
    this.cleanupAgentDir = undefined;
    if (cleanup) await cleanup().catch(() => {});
  }

  private closeDebug(): void {
    this.debugOut?.end();
    this.debugErr?.end();
    this.debugEvents?.end();
    this.debugOut = undefined;
    this.debugErr = undefined;
    this.debugEvents = undefined;
  }

  private finishFromExit(exitCode: number | null): void {
    if (this.finished) return;
    const snap = this.stream.snapshot();
    const status: ChildStatus = this.cancelled
      ? "cancelled"
      : this.timedOut
        ? "timeout"
        : exitCode === 0 && !snap.errorMessage
          ? "completed"
          : "failed";
    this.finish(status, exitCode);
  }

  private finish(status: ChildStatus, exitCode: number | null): void {
    if (this.finished) return;
    this.finished = true;
    this.status = status;
    this.pendingQuestions.clear();
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
    }
    if (this.cancelTimer) {
      clearTimeout(this.cancelTimer);
      this.cancelTimer = undefined;
    }
    this.timeoutStartedAt = undefined;

    const snap = this.stream.snapshot();
    const elapsedMs = this.getElapsedMs();
    const text = formatChildResult({
      childId: this.options.childId,
      title: this.options.title,
      depth: this.options.depth,
      model: this.options.model,
      thinking: this.options.thinking,
      status,
      exitCode,
      elapsedMs,
      snap,
      stderr: this.stderr,
      delegation: this.delegationSummary,
    });
    const error =
      snap.errorMessage ??
      (status === "failed"
        ? this.stderr.trim() || `Subagent exited with code ${exitCode ?? "null"}`
        : undefined);

    const result: ChildResult = {
      childId: this.options.childId,
      ...(this.options.title ? { title: this.options.title } : {}),
      depth: this.options.depth,
      status,
      text,
      ...(error ? { error } : {}),
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.thinking ? { thinking: this.options.thinking } : {}),
      exitCode,
      turns: snap.turns,
      toolCalls: snap.toolCalls,
      touchedFiles: snap.touchedFiles,
      inputTokens: snap.inputTokens,
      outputTokens: snap.outputTokens,
      elapsedMs,
      ...(this.delegationSummary ? { delegation: this.delegationSummary } : {}),
    };
    this.debugEvent({
      type: "finish",
      status,
      exitCode,
      elapsedMs,
      turns: snap.turns,
      toolCalls: snap.toolCalls,
      error: snap.errorMessage,
    });
    this.closeDebug();
    void this.cleanupAgentDirNow();
    this.resolveTerminal(result);
    void this.server?.close().catch(() => {});

    if (status === "completed" || status === "failed" || status === "timeout" || status === "cancelled") {
      this.options.onEvent({
        type: status,
        childId: this.options.childId,
        ...(this.options.title ? { title: this.options.title } : {}),
        depth: this.options.depth,
        result,
      });
    }
  }
}
