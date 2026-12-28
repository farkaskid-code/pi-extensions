/**
 * SubagentManager: owns the per-agent child registry, event queues, wait/answer
 * state machine, concurrency/child limits, and serial-mode single-flight rules.
 */

import { ChildAgent, type ChildAgentOptions } from "./child.ts";
import {
  contextWindowForChild,
  resolveChildModel,
  resolveChildThinking,
  type OrchestratorConfig,
  type SessionChildDefaults,
  type ThinkingLevel,
} from "./config.ts";
import type { ResolvedChildProfile } from "./profiles.ts";
import type { WorkerSnapshot } from "./events.ts";
import { MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./limits.ts";
import type {
  ChildEvent,
  ChildQuestion,
  ChildResult,
  ChildStatus,
  ChildSummary,
  ManagerEvent,
} from "./types.ts";

export interface ChildHandle {
  readonly childId: string;
  start(): Promise<void>;
  answer(questionId: string | undefined, answer: string): boolean;
  cancel(reason?: string): Promise<ChildResult>;
  dispose(): Promise<void>;
  getStatus(): ChildStatus;
  getPendingQuestions(): ChildQuestion[];
  getSummary(): ChildSummary;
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
  /** Test seam: override child construction. */
  createChild?: (options: ChildAgentOptions) => ChildHandle;
  /** Resolve the session child profile for a model (parent-side lookup). */
  resolveProfile?: (model: string, profile?: string | null) => Promise<ResolvedChildProfile>;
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
  childDefaults?: SessionChildDefaults;
  onProgress?: (snapshot: WorkerSnapshot, elapsedMs: number, profile?: string) => void;
}

export interface SpawnResult {
  childId: string;
  event?: ManagerEvent;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: string;
}

export interface AnswerResult {
  childId: string;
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

export class SubagentManager {
  private readonly options: ManagerOptions;
  private readonly createChild: (options: ChildAgentOptions) => ChildHandle;
  private readonly children = new Map<string, ChildHandle>();
  private readonly allSummaries = new Map<string, ChildSummary>();
  private readonly results = new Map<string, ChildResult>();
  private readonly contextWindows = new Map<string, number>();
  private readonly queues = new Map<string, ChildEvent[]>();
  private readonly waiters = new Set<() => void>();
  private counter = 0;
  private spawnedCount = 0;
  private disposed = false;
  private spawnQueue: Promise<void> = Promise.resolve();

  constructor(options: ManagerOptions) {
    this.options = options;
    this.createChild = options.createChild ?? ((childOptions) => new ChildAgent(childOptions));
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
      (child) => child.status === "running" || child.status === "waiting_for_answer",
    );
    if (serial) {
      if (active.length > 0) {
        throw new Error(
          `Serial mode: active run ${active[0].childId}; reply or stop it before delegating another.`,
        );
      }
    } else if (active.length >= maxConcurrency) {
      const activeIds = active.map((child) => child.childId).join(", ");
      throw new Error(
        `Concurrency limit reached (${maxConcurrency} active: ${activeIds}). Collect one before delegating another.`,
      );
    }

    if (this.spawnedCount >= config.maxChildren) {
      throw new Error(
        `Run limit reached (${config.maxChildren} runs delegated).`,
      );
    }

    if (request.signal?.aborted) throw new Error("Spawn aborted.");

    let childStarted = false;
    let childIdForCleanup: string | undefined;
    try {
      if (request.signal?.aborted) throw new Error("Spawn aborted.");
      const model = resolveChildModel(config, request.childDefaults, request.model, request.activeModel);
      let thinking = resolveChildThinking(config, request.thinking, undefined, request.parentThinking);
      let guidelines: string | undefined;
      let profileDisplay: string | undefined;
      if (request.childDefaults && this.options.resolveProfile && model === request.childDefaults.model) {
        const resolved = await this.options.resolveProfile(request.childDefaults.model, request.childDefaults.profile);
        if (resolved.missing) {
          throw new Error(
            `Child profile "${resolved.profileName}" not found for model "${request.childDefaults.model}". Available: ${resolved.available?.join(", ") || "(none)"}`,
          );
        }
        if (!request.thinking && resolved.thinkingLevel) thinking = resolved.thinkingLevel;
        guidelines = resolved.guidelines;
        profileDisplay = resolved.profileName ?? (request.childDefaults.profile === null ? "off" : undefined);
      }
      const timeoutMs =
        request.timeoutMs !== undefined && Number.isFinite(request.timeoutMs)
          ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(request.timeoutMs)))
          : config.timeoutMs;

      const childId = `s${++this.counter}`;
      childIdForCleanup = childId;

      const child = this.createChild({
        childId,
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

      this.children.set(childId, child);
      this.allSummaries.set(childId, child.getSummary());
      const contextWindow = contextWindowForChild(model, request.activeModel);
      if (contextWindow !== undefined) this.contextWindows.set(childId, contextWindow);
      this.spawnedCount++;
      try {
        await child.start();
        childStarted = true;
      } catch (err) {
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.delete(childId);
        this.spawnedCount = Math.max(0, this.spawnedCount - 1);
        throw err;
      }

      if (this.disposed) {
        await child.dispose().catch(() => {});
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.delete(childId);
        this.spawnedCount = Math.max(0, this.spawnedCount - 1);
        throw new Error("Manager disposed.");
      }
      if (request.signal?.aborted) {
        await child.cancel("Spawn aborted").catch(() => {});
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.set(childId, child.getSummary());
        this.spawnedCount = Math.max(0, this.spawnedCount - 1);
        throw new Error("Spawn aborted.");
      }

      if (serial) {
        child.setProgressCallback?.(request.onProgress);
        try {
          const event = await this.waitForEvent({ childId, signal: request.signal });
          return { childId, event, model, modelDisplayName: request.modelDisplayName, profile: profileDisplay, thinking };
        } catch (err) {
          if (request.signal?.aborted) {
            await child.cancel("Spawn aborted").catch(() => {});
            this.children.delete(childId);
            this.queues.delete(childId);
            this.allSummaries.set(childId, child.getSummary());
            this.spawnedCount = Math.max(0, this.spawnedCount - 1);
          }
          throw err;
        } finally {
          child.setProgressCallback?.(undefined);
        }
      }
      return { childId, model, modelDisplayName: request.modelDisplayName, profile: profileDisplay, thinking };
    } catch (err) {
      if (!childStarted && childIdForCleanup) {
        this.children.delete(childIdForCleanup);
        this.queues.delete(childIdForCleanup);
        this.allSummaries.delete(childIdForCleanup);
        this.contextWindows.delete(childIdForCleanup);
      }
      throw err;
    }
  }

  async answer(
    childId: string,
    answer: string,
    opts: { wait?: boolean; signal?: AbortSignal } = {},
  ): Promise<AnswerResult> {
    if (opts.signal?.aborted) throw new Error("Answer aborted.");
    const child = this.children.get(childId);
    if (!child) {
      const summary = this.allSummaries.get(childId);
      if (summary) {
        throw new Error(`Run ${childId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown run: ${childId}`);
    }
    const pending = child.getPendingQuestions();
    if (pending.length === 0) {
      throw new Error(`Run ${childId} has no pending question.`);
    }
    const ok = child.answer(pending[0].id, answer);
    if (!ok) throw new Error(`Failed to deliver reply to run ${childId}.`);
    if (opts.wait) {
      const event = await this.waitForEvent({ childId, signal: opts.signal });
      return { childId, event };
    }
    return { childId };
  }

  async waitForEvent(
    opts: { childId?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<ManagerEvent> {
    const { childId, signal } = opts;
    if (signal?.aborted) throw new Error("Wait aborted.");
    if (childId && !this.children.has(childId)) {
      const cached = this.results.get(childId);
      if (cached) return this.terminalEvent(cached);
      throw new Error(`Unknown run: ${childId}`);
    }

    const waitTimeoutMs =
      opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs)
        ? Math.max(0, opts.timeoutMs)
        : undefined;
    const deadline = waitTimeoutMs !== undefined ? Date.now() + waitTimeoutMs : undefined;

    while (true) {
      if (signal?.aborted) throw new Error("Wait aborted.");
      const event = this.takeEvent(childId);
      if (event) return event;

      if (childId) {
        const child = this.children.get(childId);
        if (!child) {
          const cached = this.results.get(childId);
          if (cached) return this.terminalEvent(cached);
          throw new Error(`Unknown run: ${childId}`);
        }
        if (child.getStatus() === "waiting_for_answer") {
          return { type: "needs_answer", children: [child.getSummary()] };
        }
      } else {
        const active = this.list();
        if (active.length === 0) return { type: "idle" };
        const waiting = active.filter((child) => child.status === "waiting_for_answer");
        if (waiting.length > 0) {
          return { type: "needs_answer", children: waiting };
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

  list(): ChildSummary[] {
    return [...this.children.values()].map((child) => child.getSummary());
  }

  /** All children spawned by this agent, including completed ones. */
  listAll(): ChildSummary[] {
    const out = new Map(this.allSummaries);
    for (const [id, child] of this.children) {
      out.set(id, child.getSummary());
    }
    return [...out.values()];
  }

  /** The parent's context window for a run, when the run inherited the active model. */
  contextWindowForRun(childId: string): number | undefined {
    return this.contextWindows.get(childId);
  }

  async cancel(childId: string, reason?: string): Promise<ChildResult> {
    const child = this.children.get(childId);
    if (!child) {
      const summary = this.allSummaries.get(childId);
      if (summary) {
        throw new Error(`Run ${childId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown run: ${childId}`);
    }
    const status = child.getStatus();
    if (status !== "running" && status !== "waiting_for_answer") {
      throw new Error(`Run ${childId} is not active (status: ${status}).`);
    }
    const result = await child.cancel(reason?.trim() || "Cancelled by parent");
    this.results.set(childId, result);
    this.allSummaries.set(childId, child.getSummary());
    this.children.delete(childId);
    this.queues.delete(childId);
    this.notify();
    return result;
  }

  async disposeAll(): Promise<void> {
    this.disposed = true;
    const children = [...this.children.values()];
    this.children.clear();
    this.notify();
    await Promise.allSettled(children.map((child) => child.dispose()));
    this.queues.clear();
    this.results.clear();
    this.allSummaries.clear();
    this.contextWindows.clear();
  }

  private enqueue(event: ChildEvent): void {
    const child = this.children.get(event.childId);
    if (!child) return;
    this.allSummaries.set(event.childId, child.getSummary());
    if (event.type === "question") {
      const queue = this.queues.get(event.childId) ?? [];
      queue.push(event);
      this.queues.set(event.childId, queue);
    } else {
      // Terminal events supersede any undelivered question for this child.
      this.queues.set(event.childId, [event]);
    }
    this.notify();
  }

  private takeEvent(childId?: string): ManagerEvent | undefined {
    if (childId) {
      const queue = this.queues.get(childId);
      if (!queue || queue.length === 0) return undefined;
      const event = queue.shift()!;
      if (queue.length === 0) this.queues.delete(childId);
      if (event.type !== "question") {
        this.results.set(childId, event.result);
        this.children.delete(childId);
        this.queues.delete(childId);
      }
      return event;
    }

    for (const id of [...this.children.keys()]) {
      const queue = this.queues.get(id);
      if (!queue || queue.length === 0) continue;
      const event = queue.shift()!;
      if (queue.length === 0) this.queues.delete(id);
      if (event.type !== "question") {
        this.results.set(id, event.result);
        this.children.delete(id);
        this.queues.delete(id);
      }
      return event;
    }
    return undefined;
  }

  private terminalEvent(result: ChildResult): ManagerEvent {
    const base = {
      childId: result.childId,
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
