/**
 * WorkerManager: owns the per-agent worker registry, event queues, wait/answer
 * state machine, concurrency/worker limits, and serial-mode single-flight rules.
 */

import { WorkerAgent, type WorkerAgentOptions } from "./worker.ts";
import {
  contextWindowForWorker,
  resolveWorkerModel,
  resolveWorkerThinking,
  type OrchestratorConfig,
  type SessionWorkerDefaults,
  type ThinkingLevel,
} from "./config.ts";
import type { ResolvedWorkerProfile } from "./profiles.ts";
import type { WorkerSnapshot } from "./events.ts";
import { MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./limits.ts";
import type {
  WorkerEvent,
  WorkerQuestion,
  WorkerResult,
  WorkerStatus,
  WorkerSummary,
  ManagerEvent,
} from "./types.ts";

export interface WorkerHandle {
  readonly workerId: string;
  start(): Promise<void>;
  answer(questionId: string | undefined, answer: string): boolean;
  cancel(reason?: string): Promise<WorkerResult>;
  dispose(): Promise<void>;
  getStatus(): WorkerStatus;
  getPendingQuestions(): WorkerQuestion[];
  getSummary(): WorkerSummary;
  setProgressCallback?: (
    callback: ((snapshot: WorkerSnapshot, elapsedMs: number, profile?: string) => void) | undefined,
  ) => void;
}

export interface ManagerOptions {
  cwd: string;
  projectTrusted: boolean;
  extensionPath: string;
  getConfig: () => Promise<OrchestratorConfig>;
  /** Explicit serial override (command/flag/env); config.serial is used when undefined. */
  isSerial: () => boolean | undefined;
  /** Test seam: override worker construction. */
  createWorker?: (options: WorkerAgentOptions) => WorkerHandle;
  /** Resolve the session worker profile for a model (parent-side lookup). */
  resolveProfile?: (model: string, profile?: string | null) => Promise<ResolvedWorkerProfile>;
}

export interface SpawnRequest {
  task: string;
  title?: string;
  context?: string;
  files?: string[];
  verify?: string;
  model?: string;
  modelDisplayName?: string;
  thinking?: ThinkingLevel;
  timeoutMs?: number;
  signal?: AbortSignal;
  activeModel?: { provider?: string; id?: string; contextWindow?: number };
  parentThinking?: ThinkingLevel;
  workerDefaults?: SessionWorkerDefaults;
  onProgress?: (snapshot: WorkerSnapshot, elapsedMs: number, profile?: string) => void;
}

export interface SpawnResult {
  workerId: string;
  event?: ManagerEvent;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: string;
}

export interface AnswerResult {
  workerId: string;
  event?: ManagerEvent;
}

function raceWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("Spawn aborted."));
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Spawn aborted."));
    };
    const onDone = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    promise.then(onDone, (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

export class WorkerManager {
  private readonly options: ManagerOptions;
  private readonly createWorker: (options: WorkerAgentOptions) => WorkerHandle;
  private readonly workers = new Map<string, WorkerHandle>();
  private readonly allSummaries = new Map<string, WorkerSummary>();
  private readonly results = new Map<string, WorkerResult>();
  private readonly contextWindows = new Map<string, number>();
  private readonly queues = new Map<string, WorkerEvent[]>();
  private readonly waiters = new Set<() => void>();
  private counter = 0;
  private disposed = false;
  private spawnQueue: Promise<void> = Promise.resolve();

  constructor(options: ManagerOptions) {
    this.options = options;
    this.createWorker = options.createWorker ?? ((workerOptions) => new WorkerAgent(workerOptions));
  }

  async spawn(request: SpawnRequest): Promise<SpawnResult> {
    if (request.signal?.aborted) throw new Error("Spawn aborted.");
    const previous = this.spawnQueue;
    let release!: () => void;
    this.spawnQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await raceWithAbort(previous, request.signal);
    } catch (err) {
      // Keep the queue serialized: our slot resolves only after the previous spawn.
      void previous.then(() => release());
      throw err;
    }
    try {
      return await this.spawnUnlocked(request);
    } finally {
      release();
    }
  }

  private async spawnUnlocked(request: SpawnRequest): Promise<SpawnResult> {
    if (this.disposed) throw new Error("Manager disposed.");
    if (request.signal?.aborted) throw new Error("Spawn aborted.");
    const task = request.task.trim();
    if (!task) throw new Error("A non-empty `task` description is required.");

    const config = await this.options.getConfig();
    const serial = this.options.isSerial() ?? config.serial;
    const maxConcurrency = serial ? 1 : config.maxConcurrency;
    const active = this.list().filter(
      (worker) => worker.status === "running" || worker.status === "waiting_for_answer",
    );
    if (serial) {
      if (active.length > 0) {
        throw new Error(
          `Serial mode: active worker ${active[0].workerId}; reply or stop it before delegating another.`,
        );
      }
    } else if (active.length >= maxConcurrency) {
      const activeIds = active.map((worker) => worker.workerId).join(", ");
      throw new Error(
        `Concurrency limit reached (${maxConcurrency} active: ${activeIds}). Collect one before delegating another.`,
      );
    }

    if (request.signal?.aborted) throw new Error("Spawn aborted.");

    let workerStarted = false;
    let workerIdForCleanup: string | undefined;
    try {
      if (request.signal?.aborted) throw new Error("Spawn aborted.");
      const model = resolveWorkerModel(config, request.workerDefaults, request.model, request.activeModel);
      let thinking = resolveWorkerThinking(config, request.thinking, undefined, request.parentThinking);
      let guidelines: string | undefined;
      let profileDisplay: string | undefined;
      // Session worker defaults give an explicit profile decision (name, default,
      // or off) when the resolved model matches them. Otherwise fall back to
      // the resolved model's default profile — this is what makes `inherit`
      // (config or per-delegate) inherit the profile as well as the model.
      const profileDecision =
        request.workerDefaults && model === request.workerDefaults.model
          ? request.workerDefaults.profile
          : undefined;
      if (this.options.resolveProfile && model) {
        const resolved = await this.options.resolveProfile(model, profileDecision);
        if (resolved.missing) {
          throw new Error(
            `Worker profile "${resolved.profileName}" not found for model "${model}". Available: ${resolved.available?.join(", ") || "(none)"}`,
          );
        }
        if (!request.thinking && resolved.thinkingLevel) thinking = resolved.thinkingLevel;
        guidelines = resolved.guidelines;
        profileDisplay = resolved.profileName ?? (profileDecision === null ? "off" : undefined);
      }
      const timeoutMs =
        request.timeoutMs !== undefined && Number.isFinite(request.timeoutMs)
          ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(request.timeoutMs)))
          : config.timeoutMs;

      const workerId = `s${++this.counter}`;
      workerIdForCleanup = workerId;

      const worker = this.createWorker({
        workerId,
        title: request.title,
        serial,
        task,
        context: request.context,
        files: request.files,
        verify: request.verify,
        model,
        ...(request.modelDisplayName ? { modelDisplayName: request.modelDisplayName } : {}),
        ...(profileDisplay ? { profile: profileDisplay } : {}),
        thinking,
        ...(guidelines ? { guidelines } : {}),
        cwd: this.options.cwd,
        projectTrusted: this.options.projectTrusted,
        timeoutMs,
        extensionPath: this.options.extensionPath,
        debugDir: config.debugDir,
        onEvent: (event) => this.enqueue(event),
      });

      if (this.disposed) throw new Error("Manager disposed.");
      if (request.signal?.aborted) throw new Error("Spawn aborted.");

      this.workers.set(workerId, worker);
      this.allSummaries.set(workerId, worker.getSummary());
      const contextWindow = contextWindowForWorker(model, request.activeModel);
      if (contextWindow !== undefined) this.contextWindows.set(workerId, contextWindow);
      try {
        await worker.start();
        workerStarted = true;
      } catch (err) {
        this.workers.delete(workerId);
        this.queues.delete(workerId);
        this.allSummaries.delete(workerId);
        throw err;
      }

      if (this.disposed) {
        await worker.dispose().catch(() => {});
        this.workers.delete(workerId);
        this.queues.delete(workerId);
        this.allSummaries.delete(workerId);
        throw new Error("Manager disposed.");
      }
      if (request.signal?.aborted) {
        await worker.cancel("Spawn aborted").catch(() => {});
        this.workers.delete(workerId);
        this.queues.delete(workerId);
        this.allSummaries.set(workerId, worker.getSummary());
        throw new Error("Spawn aborted.");
      }

      if (serial) {
        worker.setProgressCallback?.(request.onProgress);
        try {
          const event = await this.waitForEvent({ workerId, signal: request.signal });
          return { workerId, event, model, modelDisplayName: request.modelDisplayName, profile: profileDisplay, thinking };
        } catch (err) {
          if (request.signal?.aborted) {
            await worker.cancel("Spawn aborted").catch(() => {});
            this.workers.delete(workerId);
            this.queues.delete(workerId);
            this.allSummaries.set(workerId, worker.getSummary());
          }
          throw err;
        } finally {
          worker.setProgressCallback?.(undefined);
        }
      }
      return { workerId, model, modelDisplayName: request.modelDisplayName, profile: profileDisplay, thinking };
    } catch (err) {
      if (!workerStarted && workerIdForCleanup) {
        this.workers.delete(workerIdForCleanup);
        this.queues.delete(workerIdForCleanup);
        this.allSummaries.delete(workerIdForCleanup);
        this.contextWindows.delete(workerIdForCleanup);
      }
      throw err;
    }
  }

  async answer(
    workerId: string,
    answer: string,
    opts: { wait?: boolean; signal?: AbortSignal } = {},
  ): Promise<AnswerResult> {
    if (opts.signal?.aborted) throw new Error("Answer aborted.");
    const worker = this.workers.get(workerId);
    if (!worker) {
      const summary = this.allSummaries.get(workerId);
      if (summary) {
        throw new Error(`Worker ${workerId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown worker: ${workerId}`);
    }
    const pending = worker.getPendingQuestions();
    if (pending.length === 0) {
      throw new Error(`Worker ${workerId} has no pending question.`);
    }
    const ok = worker.answer(pending[0].id, answer);
    if (!ok) throw new Error(`Failed to deliver reply to worker ${workerId}.`);
    if (opts.wait) {
      const event = await this.waitForEvent({ workerId, signal: opts.signal });
      return { workerId, event };
    }
    return { workerId };
  }

  async waitForEvent(
    opts: { workerId?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<ManagerEvent> {
    const { workerId, signal } = opts;
    if (signal?.aborted) throw new Error("Wait aborted.");
    if (workerId && !this.workers.has(workerId)) {
      const cached = this.results.get(workerId);
      if (cached) return this.terminalEvent(cached);
      throw new Error(`Unknown worker: ${workerId}`);
    }

    const waitTimeoutMs =
      opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs)
        ? Math.max(0, opts.timeoutMs)
        : undefined;
    const deadline = waitTimeoutMs !== undefined ? Date.now() + waitTimeoutMs : undefined;

    while (true) {
      if (signal?.aborted) throw new Error("Wait aborted.");
      const event = this.takeEvent(workerId);
      if (event) return event;

      if (workerId) {
        const worker = this.workers.get(workerId);
        if (!worker) {
          const cached = this.results.get(workerId);
          if (cached) return this.terminalEvent(cached);
          throw new Error(`Unknown worker: ${workerId}`);
        }
        if (worker.getStatus() === "waiting_for_answer") {
          return { type: "needs_answer", workers: [worker.getSummary()] };
        }
      } else {
        const active = this.list();
        if (active.length === 0) return { type: "idle" };
        const waiting = active.filter((worker) => worker.status === "waiting_for_answer");
        if (waiting.length > 0) {
          return { type: "needs_answer", workers: waiting };
        }
      }

      const remaining = deadline !== undefined ? deadline - Date.now() : undefined;
      if (remaining !== undefined && remaining <= 0) {
        return { type: "timeout_wait", active: this.list() };
      }
      await this.waitForNotification(remaining, signal);
      if (signal?.aborted) throw new Error("Wait aborted.");
    }
  }

  list(): WorkerSummary[] {
    return [...this.workers.values()].map((worker) => worker.getSummary());
  }

  /** All workers spawned by this agent, including completed ones. */
  listAll(): WorkerSummary[] {
    const out = new Map(this.allSummaries);
    for (const [id, worker] of this.workers) {
      out.set(id, worker.getSummary());
    }
    return [...out.values()];
  }

  /** The parent's context window for a worker, when the worker inherited the active model. */
  contextWindowForWorker(workerId: string): number | undefined {
    return this.contextWindows.get(workerId);
  }

  async cancel(workerId: string, reason?: string): Promise<WorkerResult> {
    const worker = this.workers.get(workerId);
    if (!worker) {
      const summary = this.allSummaries.get(workerId);
      if (summary) {
        throw new Error(`Worker ${workerId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown worker: ${workerId}`);
    }
    const status = worker.getStatus();
    if (status !== "running" && status !== "waiting_for_answer") {
      throw new Error(`Worker ${workerId} is not active (status: ${status}).`);
    }
    const result = await worker.cancel(reason?.trim() || "Cancelled by parent");
    this.results.set(workerId, result);
    this.allSummaries.set(workerId, worker.getSummary());
    this.workers.delete(workerId);
    this.queues.delete(workerId);
    this.notify();
    return result;
  }

  async disposeAll(): Promise<void> {
    this.disposed = true;
    const workers = [...this.workers.values()];
    this.workers.clear();
    this.notify();
    await Promise.allSettled(workers.map((worker) => worker.dispose()));
    this.queues.clear();
    this.results.clear();
    this.allSummaries.clear();
    this.contextWindows.clear();
  }

  private enqueue(event: WorkerEvent): void {
    const worker = this.workers.get(event.workerId);
    if (!worker) return;
    this.allSummaries.set(event.workerId, worker.getSummary());
    if (event.type === "question") {
      const queue = this.queues.get(event.workerId) ?? [];
      queue.push(event);
      this.queues.set(event.workerId, queue);
    } else {
      // Terminal events supersede any undelivered question for this worker.
      this.queues.set(event.workerId, [event]);
    }
    this.notify();
  }

  private takeEvent(workerId?: string): ManagerEvent | undefined {
    if (workerId) {
      const queue = this.queues.get(workerId);
      if (!queue || queue.length === 0) return undefined;
      const event = queue.shift()!;
      if (queue.length === 0) this.queues.delete(workerId);
      if (event.type !== "question") {
        this.results.set(workerId, event.result);
        this.workers.delete(workerId);
        this.queues.delete(workerId);
      }
      return event;
    }

    for (const id of [...this.workers.keys()]) {
      const queue = this.queues.get(id);
      if (!queue || queue.length === 0) continue;
      const event = queue.shift()!;
      if (queue.length === 0) this.queues.delete(id);
      if (event.type !== "question") {
        this.results.set(id, event.result);
        this.workers.delete(id);
        this.queues.delete(id);
      }
      return event;
    }
    return undefined;
  }

  private terminalEvent(result: WorkerResult): ManagerEvent {
    const base = {
      workerId: result.workerId,
      ...(result.title ? { title: result.title } : {}),
      result,
    };
    switch (result.status) {
      case "completed":
        return { type: "completed", ...base };
      case "timeout":
        return { type: "timeout", ...base };
      case "cancelled":
        return { type: "cancelled", ...base };
      case "failed":
      default:
        return { type: "failed", ...base };
    }
  }

  private notify(): void {
    const waiters = [...this.waiters];
    this.waiters.clear();
    for (const resolve of waiters) resolve();
  }

  private waitForNotification(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        this.waiters.delete(done);
        resolve();
      };
      this.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) {
        done();
        return;
      }
      if (timeoutMs !== undefined) {
        timer = setTimeout(done, timeoutMs);
      }
    });
  }
}
