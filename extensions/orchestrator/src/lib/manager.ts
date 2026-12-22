/**
 * SubagentManager: owns the per-agent child registry, event queues, wait/answer
 * state machine, concurrency/depth limits, and serial-mode single-flight rules.
 */

import { ChildAgent, type ChildAgentOptions } from "./child.ts";
import {
  childContextPool,
  effectiveMaxConcurrency,
  resolveModelForDepth,
  resolveThinkingForDepth,
  type OrchestratorConfig,
  type ThinkingLevel,
} from "./config.ts";
import type { WorkerSnapshot } from "./events.ts";
import { HEALTH_TIMEOUT_MS, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./limits.ts";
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
    callback: ((snapshot: WorkerSnapshot, elapsedMs: number) => void) | undefined,
  ) => void;
}

export interface ManagerOptions {
  cwd: string;
  projectTrusted: boolean;
  extensionPath: string;
  getConfig: () => Promise<OrchestratorConfig>;
  /** Explicit serial override (command/flag/env); config.serial is used when undefined. */
  isSerial: () => boolean | undefined;
  /** Hierarchical ID prefix for children (e.g. "s1" -> "s1.1"). */
  idPrefix?: string;
  /** Optional shared total-agent budget reservation; returns a lease id. */
  reserveBudget?: () => Promise<string | undefined>;
  /** Optional refund when a reserved spawn fails before the child starts. */
  releaseBudget?: (leaseId: string) => Promise<void>;
  /** Optional active context-token budget reservation; returns a lease id. */
  reserveContextBudget?: (tokens: number) => Promise<string | undefined>;
  /** Release an active context-token lease when a child finishes/cancels. */
  releaseContextBudget?: (leaseId: string) => Promise<void>;
  /** Resolve a model's context window for per-child compaction overrides. */
  resolveModelContextWindow?: (model: string | undefined) => number | undefined;
  /** Called when the child tree changes (spawn/question/completion/cancel). */
  onTreeChange?: () => void;
  /** Test seam: override child construction. */
  createChild?: (options: ChildAgentOptions) => ChildHandle;
}

export interface SpawnRequest {
  task: string;
  title?: string;
  context?: string;
  files?: string[];
  verify?: string;
  /** Child depth (top-level spawns depth 1). */
  depth: number;
  /** Optional absolute max depth cap for this child's subtree. */
  maxDepth?: number;
  model?: string;
  thinking?: ThinkingLevel;
  timeoutMs?: number;
  contextBudget?: number;
  signal?: AbortSignal;
  activeModel?: { provider?: string; id?: string };
  parentThinking?: ThinkingLevel;
  onProgress?: (snapshot: WorkerSnapshot, elapsedMs: number) => void;
}

export interface SpawnResult {
  childId: string;
  event?: ManagerEvent;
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

async function checkHealth(url: string): Promise<void> {
  const timeoutSignal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: timeoutSignal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Worker server unreachable at ${url} (${message}).`);
  }
}

export class SubagentManager {
  private readonly options: ManagerOptions;
  private readonly createChild: (options: ChildAgentOptions) => ChildHandle;
  private readonly idPrefix: string;
  private readonly children = new Map<string, ChildHandle>();
  private readonly allSummaries = new Map<string, ChildSummary>();
  private readonly results = new Map<string, ChildResult>();
  private readonly queues = new Map<string, ChildEvent[]>();
  private readonly contextLeases = new Map<string, string>();
  private readonly waiters = new Set<() => void>();
  private counter = 0;
  private spawnedCount = 0;
  private disposed = false;
  private spawnQueue: Promise<void> = Promise.resolve();

  constructor(options: ManagerOptions) {
    this.options = options;
    this.idPrefix = options.idPrefix?.trim() || "";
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
    if (!Number.isInteger(request.depth) || request.depth < 1) {
      throw new Error(`Invalid child depth: ${request.depth}`);
    }

    const config = await this.options.getConfig();
    const serial = this.options.isSerial() ?? config.serial;
    const requestedMaxDepth =
      request.maxDepth !== undefined && Number.isFinite(request.maxDepth)
        ? Math.max(0, Math.trunc(request.maxDepth))
        : undefined;
    const effectiveMaxDepth = Math.min(
      config.maxDepth,
      requestedMaxDepth ?? config.maxDepth,
    );
    if (request.depth > effectiveMaxDepth) {
      throw new Error(
        `Delegation blocked: child depth ${request.depth} exceeds maxDepth (${effectiveMaxDepth}).`,
      );
    }

    const maxConcurrency = effectiveMaxConcurrency(config);
    const active = this.list().filter(
      (child) => child.status === "running" || child.status === "waiting_for_answer",
    );
    if (serial) {
      if (active.length > 0) {
        throw new Error(
          `Serial mode: active subagent ${active[0].childId}; answer or cancel it before spawning another.`,
        );
      }
    } else if (active.length >= maxConcurrency) {
      const activeIds = active.map((child) => child.childId).join(", ");
      throw new Error(
        `Concurrency limit reached (${maxConcurrency} active: ${activeIds}). Wait for one to finish before spawning another.`,
      );
    }

    if (this.spawnedCount >= config.maxChildren) {
      throw new Error(
        `Subagent limit reached (${config.maxChildren} children spawned by this agent).`,
      );
    }

    if (request.signal?.aborted) throw new Error("Spawn aborted.");

    if (config.healthUrl) {
      await checkHealth(config.healthUrl);
    }

    if (request.signal?.aborted) throw new Error("Spawn aborted.");

    let budgetLease: string | undefined;
    if (this.options.reserveBudget) {
      const lease = await this.options.reserveBudget();
      if (!lease) {
        throw new Error("Total agent budget exhausted; cannot spawn another subagent.");
      }
      budgetLease = lease;
    }

    let childStarted = false;
    let contextLease: string | undefined;
    let childIdForCleanup: string | undefined;
    try {
      if (request.signal?.aborted) throw new Error("Spawn aborted.");
      const model = resolveModelForDepth(
        config,
        request.depth,
        request.model,
        request.activeModel,
      );
      const thinking = resolveThinkingForDepth(
        config,
        request.depth,
        request.thinking,
        request.parentThinking,
      );
      const timeoutMs =
        request.timeoutMs !== undefined && Number.isFinite(request.timeoutMs)
          ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(request.timeoutMs)))
          : config.timeoutMs;

      const baseId = `s${++this.counter}`;
      const childId = this.idPrefix ? `${this.idPrefix}.${baseId.slice(1)}` : baseId;
      childIdForCleanup = childId;

      const modelContextWindow = this.options.resolveModelContextWindow?.(model);
      const pool = childContextPool(config);
      let requestedContextBudget: number | undefined;
      if (request.contextBudget !== undefined && Number.isFinite(request.contextBudget)) {
        requestedContextBudget = Math.trunc(request.contextBudget);
      } else if (config.contextBudgetTotal > 0) {
        if (pool <= 0) {
          throw new Error("Context budget pool is empty; increase contextBudgetTotal or reduce contextBudgetReserve.");
        }
        requestedContextBudget =
          config.defaultChildContextBudget > 0
            ? Math.min(config.defaultChildContextBudget, pool)
            : Math.floor(pool / Math.max(1, maxConcurrency));
      }
      let contextBudget: number | undefined;
      if (requestedContextBudget !== undefined) {
        if (requestedContextBudget <= 0) {
          throw new Error("contextBudget must be a positive number of tokens.");
        }
        if (!modelContextWindow || modelContextWindow <= 0) {
          throw new Error(
            `Cannot resolve context window for model ${model ?? "(default)"}; cannot enforce contextBudget ${requestedContextBudget}.`,
          );
        }
        if (config.contextBudgetTotal > 0 && requestedContextBudget > pool) {
          throw new Error(
            `contextBudget ${requestedContextBudget} exceeds child context pool ${pool}.`,
          );
        }
        if (requestedContextBudget > modelContextWindow) {
          requestedContextBudget = modelContextWindow;
        }
        if (config.contextBudgetTotal > 0) {
          if (!this.options.reserveContextBudget) {
            throw new Error("Context budget server is unavailable.");
          }
          contextLease = await this.options.reserveContextBudget(requestedContextBudget);
          if (!contextLease) {
            throw new Error(
              `Context budget exhausted: requested ${requestedContextBudget} tokens (pool ${pool}).`,
            );
          }
          this.contextLeases.set(childId, contextLease);
        }
        contextBudget = requestedContextBudget;
      }

      const child = this.createChild({
        childId,
        title: request.title,
        depth: request.depth,
        maxDepth: effectiveMaxDepth,
        serial,
        task,
        context: request.context,
        files: request.files,
        verify: request.verify,
        model,
        thinking,
        contextBudget,
        modelContextWindow,
        modelKey: model,
        cwd: this.options.cwd,
        projectTrusted: this.options.projectTrusted,
        timeoutMs,
        extensionPath: this.options.extensionPath,
        childExtensions: config.childExtensions,
        debugDir: config.debugDir,
        onEvent: (event) => this.enqueue(event),
      });

      if (this.disposed) throw new Error("Manager disposed.");
      if (request.signal?.aborted) throw new Error("Spawn aborted.");

      this.children.set(childId, child);
      this.allSummaries.set(childId, child.getSummary());
      this.spawnedCount++;
      this.notifyTreeChange();
      try {
        await child.start();
        childStarted = true;
      } catch (err) {
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.delete(childId);
        this.spawnedCount = Math.max(0, this.spawnedCount - 1);
        this.notifyTreeChange();
        throw err;
      }

      if (this.disposed) {
        await child.dispose().catch(() => {});
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.set(childId, child.getSummary());
        this.releaseContextLease(childId);
        this.notifyTreeChange();
        throw new Error("Manager disposed.");
      }
      if (request.signal?.aborted) {
        await child.cancel("Spawn aborted").catch(() => {});
        this.children.delete(childId);
        this.queues.delete(childId);
        this.allSummaries.set(childId, child.getSummary());
        this.releaseContextLease(childId);
        this.notifyTreeChange();
        throw new Error("Spawn aborted.");
      }

      if (serial) {
        child.setProgressCallback?.(request.onProgress);
        try {
          const event = await this.waitForEvent({ childId, signal: request.signal });
          return { childId, event };
        } catch (err) {
          if (request.signal?.aborted) {
            await child.cancel("Spawn aborted").catch(() => {});
            this.children.delete(childId);
            this.queues.delete(childId);
            this.allSummaries.set(childId, child.getSummary());
            this.releaseContextLease(childId);
            this.notifyTreeChange();
          }
          throw err;
        } finally {
          child.setProgressCallback?.(undefined);
        }
      }
      return { childId };
    } catch (err) {
      if (budgetLease && !childStarted && this.options.releaseBudget) {
        await this.options.releaseBudget(budgetLease).catch(() => {});
      }
      if (contextLease && !childStarted && this.options.releaseContextBudget) {
        await this.options.releaseContextBudget(contextLease).catch(() => {});
      }
      if (childIdForCleanup) this.contextLeases.delete(childIdForCleanup);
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
        throw new Error(`Subagent ${childId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown subagent: ${childId}`);
    }
    const pending = child.getPendingQuestions();
    if (pending.length === 0) {
      throw new Error(`Subagent ${childId} has no pending question.`);
    }
    const ok = child.answer(pending[0].id, answer);
    if (!ok) throw new Error(`Failed to deliver answer to subagent ${childId}.`);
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
      throw new Error(`Unknown subagent: ${childId}`);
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
          throw new Error(`Unknown subagent: ${childId}`);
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

  /** All children spawned by this agent, including completed ones and delegation subtrees. */
  listAll(): ChildSummary[] {
    const out = new Map(this.allSummaries);
    for (const [id, child] of this.children) {
      out.set(id, child.getSummary());
    }
    return [...out.values()];
  }

  async cancel(childId: string, reason?: string): Promise<ChildResult> {
    const child = this.children.get(childId);
    if (!child) {
      const summary = this.allSummaries.get(childId);
      if (summary) {
        throw new Error(`Subagent ${childId} is not active (status: ${summary.status}).`);
      }
      throw new Error(`Unknown subagent: ${childId}`);
    }
    const result = await child.cancel(reason?.trim() || "Cancelled by parent");
    this.results.set(childId, result);
    this.allSummaries.set(childId, child.getSummary());
    this.children.delete(childId);
    this.queues.delete(childId);
    this.releaseContextLease(childId);
    this.notify();
    this.notifyTreeChange();
    return result;
  }

  async disposeAll(): Promise<void> {
    this.disposed = true;
    const children = [...this.children.values()];
    for (const child of children) this.releaseContextLease(child.childId);
    this.children.clear();
    this.notify();
    await Promise.allSettled(children.map((child) => child.dispose()));
    this.queues.clear();
    this.results.clear();
  }

  private enqueue(event: ChildEvent): void {
    const child = this.children.get(event.childId);
    if (!child) return;
    const summary = child.getSummary();
    if (event.type !== "question" && event.result.delegation) {
      summary.delegation = event.result.delegation;
    }
    this.allSummaries.set(event.childId, summary);
    if (event.type !== "question") this.releaseContextLease(event.childId);
    this.notifyTreeChange();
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
      depth: result.depth,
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

  private releaseContextLease(childId: string): void {
    const lease = this.contextLeases.get(childId);
    if (!lease) return;
    this.contextLeases.delete(childId);
    if (this.options.releaseContextBudget) {
      void this.options.releaseContextBudget(lease).catch(() => {});
    }
  }

  private notifyTreeChange(): void {
    try {
      this.options.onTreeChange?.();
    } catch {
      // Tree-change notifications are best-effort.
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
