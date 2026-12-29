/**
 * WorkerAgent: one headless Pi worker process plus its parent-side IPC server,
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
  CANCEL_GRACE_MS,
  ENV_IPC,
  ENV_ROLE,
  ENV_SERIAL,
  ENV_TITLE,
  ENV_TOKEN,
  ENV_LEGACY_WORKER_GUIDELINES,
  ENV_WORKER_GUIDELINES,
  ENV_BIN,
  KILL_GRACE_MS,
  MAX_STDERR_CHARS,
} from "./limits.ts";
import {
  startQuestionServer,
  type QuestionPayload,
  type QuestionServer,
} from "./ipc.ts";
import { buildWorkerPrompt, formatWorkerResult } from "./prompt.ts";
import type {
  WorkerEvent,
  WorkerQuestion,
  WorkerResult,
  WorkerStatus,
  WorkerSummary,
} from "./types.ts";

export interface WorkerAgentOptions {
  workerId: string;
  title?: string;
  serial: boolean;
  task: string;
  context?: string;
  files?: string[];
  verify?: string;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: ThinkingLevel;
  guidelines?: string;
  cwd: string;
  projectTrusted: boolean;
  timeoutMs: number;
  extensionPath: string;
  debugDir?: string;
  onEvent: (event: WorkerEvent) => void;
  onProgress?: (snapshot: WorkerSnapshot, elapsedMs: number, profile?: string) => void;
}

function isProcessExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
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

function terminateProcess(proc: ChildProcess, detached: boolean): void {
  if (isProcessExited(proc)) return;
  const send = (signal: NodeJS.Signals) => {
    if (proc.pid) signalPid(proc.pid, signal, detached);
  };
  send("SIGTERM");
  const timer = setTimeout(() => {
    if (!isProcessExited(proc) && proc.pid) {
      signalPid(proc.pid, "SIGKILL", detached);
    }
  }, KILL_GRACE_MS);
  timer.unref?.();
}

export class WorkerAgent {
  readonly workerId: string;
  private readonly options: WorkerAgentOptions;
  private status: WorkerStatus = "running";
  private proc: ChildProcess | undefined;
  private detached = false;
  private server: QuestionServer | undefined;
  private readonly stream = new WorkerEventStream();
  private stderr = "";
  private readonly startedAt = Date.now();
  private readonly pendingQuestions = new Map<string, WorkerQuestion>();
  private timeoutRemainingMs: number;
  private timeoutStartedAt: number | undefined;
  private timeoutTimer: NodeJS.Timeout | undefined;
  private timedOut = false;
  private cancelled = false;
  private finished = false;
  private lastProgressAt = 0;
  private onProgress: ((snapshot: WorkerSnapshot, elapsedMs: number, profile?: string) => void) | undefined;
  private cancelTimer: NodeJS.Timeout | undefined;
  private debugOut: WriteStream | undefined;
  private debugErr: WriteStream | undefined;
  private debugEvents: WriteStream | undefined;
  private resolveTerminal!: (result: WorkerResult) => void;
  private readonly terminalPromise: Promise<WorkerResult>;

  constructor(options: WorkerAgentOptions) {
    this.options = options;
    this.workerId = options.workerId;
    this.onProgress = options.onProgress;
    this.timeoutRemainingMs = options.timeoutMs;
    this.terminalPromise = new Promise<WorkerResult>((resolve) => {
      this.resolveTerminal = resolve;
    });
  }

  get terminal(): Promise<WorkerResult> {
    return this.terminalPromise;
  }

  getStatus(): WorkerStatus {
    return this.status;
  }

  setProgressCallback(
    callback: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined,
  ): void {
    this.onProgress = callback;
  }

  getPendingQuestions(): WorkerQuestion[] {
    return [...this.pendingQuestions.values()];
  }

  getElapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  getSummary(): WorkerSummary {
    const snap = this.stream.snapshot();
    const pending = this.pendingQuestions.values().next().value as WorkerQuestion | undefined;
    return {
      workerId: this.options.workerId,
      ...(this.options.title ? { title: this.options.title } : {}),
      status: this.status,
      elapsedMs: this.getElapsedMs(),
      turns: snap.turns,
      toolCalls: snap.toolCalls,
      ...(snap.lastTool ? { lastTool: snap.lastTool } : {}),
      ...(pending ? { pendingQuestion: pending.question } : {}),
      ...(this.proc?.pid ? { pid: this.proc.pid } : {}),
    };
  }

  async start(): Promise<void> {
    const token = randomBytes(16).toString("hex");
    try {
      this.server = await startQuestionServer({
        token,
        onQuestion: (question) => this.handleQuestion(question),
      });
    } catch (err) {
      this.stderr = (err as Error).message;
      this.finish("failed", -1);
      throw err;
    }
    if (this.finished || this.cancelled) {
      await this.server.close().catch(() => {});
      return;
    }

    try {
      const prompt = buildWorkerPrompt({
        task: this.options.task,
        context: this.options.context,
        files: this.options.files,
        verify: this.options.verify,
      });

      const args = [
        "--mode",
        "json",
        "--no-session",
        "--offline",
        "--no-mcp",
        "--no-extensions",
        "-e",
        this.options.extensionPath,
      ];
      if (this.options.projectTrusted) args.push("--approve");
      if (this.options.model) args.push("--model", this.options.model);
      if (this.options.thinking) args.push("--thinking", this.options.thinking);

      const workerEnv: NodeJS.ProcessEnv = {
        ...process.env,
        [ENV_ROLE]: "worker",
        [ENV_SERIAL]: this.options.serial ? "1" : "0",
        [ENV_IPC]: this.server.address,
        [ENV_TOKEN]: token,
      };
      if (this.options.title) workerEnv[ENV_TITLE] = this.options.title;
      else delete workerEnv[ENV_TITLE];
      if (this.options.guidelines?.trim()) workerEnv[ENV_WORKER_GUIDELINES] = this.options.guidelines.trim();
      else delete workerEnv[ENV_WORKER_GUIDELINES];
      delete workerEnv[ENV_LEGACY_WORKER_GUIDELINES];
      delete workerEnv.PI_SESSION_FILE;
      delete workerEnv.PI_SESSION_ID;

      args.push("--print", "--", prompt);

      const bin = process.env[ENV_BIN]?.trim() || "pi";
      this.detached = process.platform !== "win32";

      await this.setupDebug(args, workerEnv, token);
      if (this.finished || this.cancelled) {
        this.closeDebug();
        await this.server.close().catch(() => {});
        return;
      }

      let proc: ChildProcess;
      try {
        proc = spawn(bin, args, {
          cwd: this.options.cwd,
          env: workerEnv,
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
      proc.on("error", (err) => {
        this.stderr = this.stderr ? `${this.stderr}\n${err.message}` : err.message;
        this.finish("failed", -1);
      });
      try {
        await spawned;
      } catch (err) {
        this.stderr = this.stderr ? `${this.stderr}\n${(err as Error).message}` : (err as Error).message;
        this.finish("failed", -1);
        throw err;
      }

      if (this.finished || this.cancelled) return;
      this.startTimeout();
    } catch (err) {
      await this.server?.close().catch(() => {});
      this.closeDebug();
      if (!this.finished) this.finish("failed", -1);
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

  async cancel(reason?: string): Promise<WorkerResult> {
    if (this.finished) return this.terminalPromise;
    this.cancelled = true;
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
    }
    this.timeoutStartedAt = undefined;
    this.debugEvent({ type: "cancel", reason });
    this.server?.sendCancel(reason);
    if (this.proc && !isProcessExited(this.proc)) {
      // Give the worker a short grace period to exit after the IPC cancel,
      // then escalate to SIGTERM/SIGKILL.
      if (this.cancelTimer) {
        clearTimeout(this.cancelTimer);
        this.cancelTimer = undefined;
      }
      const proc = this.proc;
      this.cancelTimer = setTimeout(() => {
        this.cancelTimer = undefined;
        if (!this.finished && !isProcessExited(proc)) {
          terminateProcess(proc, this.detached);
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
      await this.cancel("Parent stopped worker");
    }
    await this.server?.close().catch(() => {});
  }

  private handleQuestion(payload: QuestionPayload): void {
    if (this.finished || this.timedOut || this.cancelled) return;
    const question: WorkerQuestion = {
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
      workerId: this.options.workerId,
      ...(this.options.title ? { title: this.options.title } : {}),
      question,
    });
  }

  private emitProgress(): void {
    if (this.finished || !this.onProgress) return;
    const now = Date.now();
    if (now - this.lastProgressAt < 400) return;
    this.lastProgressAt = now;
    try {
      this.onProgress(this.stream.snapshot(), this.getElapsedMs(), this.options.profile);
    } catch {
      // Progress callbacks must never break the worker lifecycle.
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
      terminateProcess(this.proc, this.detached);
    } else {
      this.finish("timeout", this.proc?.exitCode ?? null);
    }
  }

  private async setupDebug(
    args: string[],
    workerEnv: NodeJS.ProcessEnv,
    token: string,
  ): Promise<void> {
    const dir = this.options.debugDir?.trim();
    if (!dir) return;
    try {
      await mkdir(dir, { recursive: true });
      const safeId = this.options.workerId.replace(/[^A-Za-z0-9._-]/g, "_");
      const meta = {
        workerId: this.options.workerId,
        title: this.options.title,
        serial: this.options.serial,
        model: this.options.model,
        thinking: this.options.thinking,
        ...(this.options.guidelines ? { guidelines: this.options.guidelines } : {}),
        cwd: this.options.cwd,
        args,
        env: {
          [ENV_ROLE]: workerEnv[ENV_ROLE],
          [ENV_SERIAL]: workerEnv[ENV_SERIAL],
          [ENV_TITLE]: workerEnv[ENV_TITLE],
          [ENV_IPC]: workerEnv[ENV_IPC],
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
        workerId: this.options.workerId,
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
    const status: WorkerStatus = this.cancelled
      ? "cancelled"
      : this.timedOut
        ? "timeout"
        : exitCode === 0 && !snap.errorMessage
          ? "completed"
          : "failed";
    this.finish(status, exitCode);
  }

  private finish(status: WorkerStatus, exitCode: number | null): void {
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
    const text = formatWorkerResult({
      workerId: this.options.workerId,
      title: this.options.title,
      model: this.options.model,
      modelDisplayName: this.options.modelDisplayName,
      profile: this.options.profile,
      thinking: this.options.thinking,
      status,
      exitCode,
      elapsedMs,
      snap,
      stderr: this.stderr,
    });
    const error =
      snap.errorMessage ??
      (status === "failed"
        ? this.stderr.trim() || `Worker exited with code ${exitCode ?? "null"}`
        : undefined);

    const result: WorkerResult = {
      workerId: this.options.workerId,
      ...(this.options.title ? { title: this.options.title } : {}),
      status,
      text,
      ...(error ? { error } : {}),
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.modelDisplayName ? { modelDisplayName: this.options.modelDisplayName } : {}),
      ...(this.options.profile ? { profile: this.options.profile } : {}),
      ...(this.options.thinking ? { thinking: this.options.thinking } : {}),
      exitCode,
      turns: snap.turns,
      toolCalls: snap.toolCalls,
      touchedFiles: snap.touchedFiles,
      inputTokens: snap.inputTokens,
      outputTokens: snap.outputTokens,
      reasoningTokens: snap.reasoningTokens,
      contextTokens: snap.contextTokens,
      compactions: snap.compactions,
      ...(snap.lastCompaction ? { lastCompaction: snap.lastCompaction } : {}),
      elapsedMs,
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
    this.resolveTerminal(result);
    void this.server?.close().catch(() => {});

    if (status === "completed" || status === "failed" || status === "timeout" || status === "cancelled") {
      this.options.onEvent({
        type: status,
        workerId: this.options.workerId,
        ...(this.options.title ? { title: this.options.title } : {}),
        result,
      });
    }
  }
}
