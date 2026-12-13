/**
 * Shared LSP runtime pool for both extension entrypoints (`index.ts` for
 * diagnostics, `nav.ts` for navigation). The pool owns the language-server
 * process lifecycle and the file -> server resolution, so both extensions in
 * the same process share one set of stdio servers.
 *
 * The singleton is anchored on `globalThis` via `Symbol.for(...)`, which
 * survives `/reload` (extension factories re-run in the same process).
 * Extensions hold the pool with unique holder symbols: the pool only shuts
 * down once the last holder releases it.
 */

import { readFile, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { LspClient } from "./client.ts";
import { SerialQueue } from "./lib/async.ts";
import { mergeRules, ruleMatches, type ServerRule } from "./lib/config.ts";
import { CONFIG_MARKER, getGlobalServers, getProjectServers } from "./lib/config-io.ts";
import { FailureTracker } from "./lib/failures.ts";
import { sanitize } from "./lib/format.ts";
import {
  IDLE_SWEEP_INTERVAL_MS,
  IDLE_TIMEOUT_MS,
  NOTIFY_COOLDOWN_MS,
  REQUEST_TIMEOUT_MS,
} from "./lib/limits.ts";
import {
  clearCaches,
  findProjectRoot,
  pickRule,
  satisfiesRequires,
  sameLineage,
  type PickedServer,
} from "./lib/resolve.ts";

/** A file resolved to a concrete server, project root, and document URI. */
export interface ResolvedTarget {
  picked: PickedServer;
  projectRoot: string;
  rootUri: string;
  uri: string;
  ext: string;
}

export class LspPool {
  /** Live clients by (server, projectRoot) key. */
  private readonly clients = new Map<string, LspClient>();
  /** Every live client, including ones evicted from `clients` (idle/crash). */
  private readonly allClients = new Set<LspClient>();
  readonly failures = new FailureTracker();
  private readonly notified = new Map<string, number>();
  private readonly lastUsed = new Map<string, number>();
  readonly fileQueue = new SerialQueue();
  /** Monotonic edit sequence per file URI, so stale background work is dropped. */
  readonly fileEdits = new Map<string, number>();
  private readonly holders = new Set<symbol>();
  private shuttingDown = false;
  private lastSweep = 0;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private shutdownController = new AbortController();

  /** Optional hook invoked when a live client is evicted (idle sweep or crash). */
  onClientEvict: ((key: string) => void) | undefined;

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  get shutdownSignal(): AbortSignal {
    return this.shutdownController.signal;
  }

  /** Stable identity for the (server, projectRoot) client slot. */
  clientKey(rule: ServerRule, projectRoot: string): string {
    return JSON.stringify([rule.id, projectRoot]);
  }

  /** Serialize per-file work; case-fold the key on Windows. */
  queueKey(absolutePath: string): string {
    return process.platform === "win32" ? absolutePath.toLowerCase() : absolutePath;
  }

  /**
   * Claim the pool for an extension. Idempotent per holder; refreshes the
   * shutdown controller if a previous holder released the pool.
   */
  acquire(holderId: symbol): void {
    this.holders.add(holderId);
    this.shuttingDown = false;
    if (this.shutdownController.signal.aborted) {
      this.shutdownController = new AbortController();
    }
    this.startSweepTimer();
  }

  /**
   * Release the pool for an extension. Only when the last holder leaves does
   * the pool tear down: every live client is shut down and all caches reset.
   */
  async release(holderId: symbol): Promise<void> {
    this.holders.delete(holderId);
    if (this.holders.size > 0) return;

    this.shuttingDown = true;
    this.shutdownController.abort();
    this.stopSweepTimer();
    const shutdowns = [...this.allClients].map((client) => client.shutdown());
    this.allClients.clear();
    this.clients.clear();
    this.lastUsed.clear();
    this.notified.clear();
    this.failures.reset();
    this.fileQueue.reset();
    this.fileEdits.clear();
    clearCaches();
    await Promise.allSettled(shutdowns);
  }

  /** Per-session reset of pool state (called by the diagnostics entrypoint). */
  resetSession(): void {
    this.lastSweep = 0;
    this.failures.reset();
    this.notified.clear();
    this.fileEdits.clear();
    clearCaches();
  }

  private notifyThrottled(key: string, ctx: ExtensionContext, message: string): void {
    const now = Date.now();
    const last = this.notified.get(key) ?? 0;
    if (now - last < NOTIFY_COOLDOWN_MS) return;
    this.notified.set(key, now);
    try {
      ctx.ui.notify(message, "warning");
    } catch {
      // A stale extension context must not break the transport.
    }
  }

  /** Close clients that have not been used for a while, bounded by a periodic sweep. */
  private sweepIdleClients(now: number): void {
    if (now - this.lastSweep < IDLE_SWEEP_INTERVAL_MS) return;
    this.lastSweep = now;
    for (const [key, client] of this.clients) {
      const used = this.lastUsed.get(key) ?? 0;
      if (now - used <= IDLE_TIMEOUT_MS) continue;
      this.clients.delete(key);
      this.lastUsed.delete(key);
      this.onClientEvict?.(key);
      client.close();
    }
  }

  private startSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweepIdleClients(Date.now()), IDLE_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  private stopSweepTimer(): void {
    if (!this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  private scheduleFailure(key: string, permanent = false): void {
    if (this.shuttingDown) return;
    this.failures.schedule(key, permanent);
  }

  /**
   * Resolve an absolute file path to the server that should handle it:
   * user-level rules first, then the nearest project root, then project-local
   * config for trusted projects. Returns undefined when nothing claims the
   * file or no binary is installed (the latter notifies the user, throttled).
   */
  async resolveServerForFile(
    absolutePath: string,
    ctx: ExtensionContext,
  ): Promise<ResolvedTarget | undefined> {
    const ext = extname(absolutePath).toLowerCase();

    // 1. User-level rules, used to locate the project root before any
    //    project-local config can be read.
    const globalServers = await getGlobalServers();
    if (this.shuttingDown) return undefined;
    const globalRules = mergeRules(globalServers);

    // 2. Root: nearest ancestor holding a marker for a rule that claims this
    //    file. `.pi/lsp.json` is included so unknown file types still root.
    const markers = [
      ...new Set([
        ...globalRules
          .filter((rule) => ruleMatches(rule, ext, basename(absolutePath)))
          .flatMap((rule) => rule.rootMarkers),
        CONFIG_MARKER,
        ".git",
      ]),
    ];
    const projectRoot = findProjectRoot(absolutePath, markers, ctx.cwd);
    const projectTrusted = ctx.isProjectTrusted() && sameLineage(ctx.cwd, projectRoot);

    // 3. Project-local config may add or override rules; trusted projects only.
    const servers = projectTrusted
      ? [...globalServers, ...(await getProjectServers(projectRoot))]
      : globalServers;
    if (this.shuttingDown) return undefined;

    const rules = mergeRules(servers);
    const picked = await pickRule(absolutePath, rules, projectRoot, projectTrusted);
    if (!picked) {
      // A rule claims this file (and its project prerequisites are met) but no binary is installed.
      const claimed = rules.filter(
        (rule) =>
          ruleMatches(rule, ext, basename(absolutePath)) && satisfiesRequires(rule, projectRoot),
      );
      if (claimed.length > 0) {
        this.notifyThrottled(
          `missing:${claimed.map((rule) => rule.id).join(",")}`,
          ctx,
          `LSP: no ${claimed.flatMap((rule) => rule.binaries).join(" or ")} binary found`,
        );
      }
      return undefined;
    }

    return {
      picked,
      projectRoot,
      rootUri: pathToFileURL(projectRoot).toString(),
      uri: pathToFileURL(absolutePath).toString(),
      ext,
    };
  }

  /**
   * Return the live client for (server, projectRoot), spawning one if needed.
   * Evicted or backoff-blocked servers return undefined.
   */
  getOrCreateClient(
    picked: PickedServer,
    projectRoot: string,
    cwd: string,
    ctx: ExtensionContext,
  ): LspClient | undefined {
    if (this.shuttingDown) return undefined;
    this.sweepIdleClients(Date.now());

    const { rule, binary } = picked;
    const key = this.clientKey(rule, projectRoot);
    const existing = this.clients.get(key);
    if (existing) {
      if (!existing.isClosed) {
        this.lastUsed.set(key, Date.now());
        return existing;
      }
      this.clients.delete(key);
      this.lastUsed.delete(key);
    }

    if (this.failures.blocked(key)) return undefined;

    const holder: { client?: LspClient } = {};
    let client: LspClient;
    try {
      const configuredCwd = rule.cwd?.replace("{root}", projectRoot);
      client = new LspClient({
        binary,
        args: rule.args,
        cwd: configuredCwd ? resolve(projectRoot, configuredCwd) : cwd,
        env: rule.env ? { ...process.env, ...rule.env } : undefined,
        quietMs: rule.quietMs,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        startupTimeoutMs: rule.startupTimeoutMs,
        initializationOptions: rule.initializationOptions,
        settings: rule.settings,
        diagnosticsMode: rule.diagnosticsMode,
        onExit: (reason) => {
          if (holder.client) this.allClients.delete(holder.client);
          if (this.clients.get(key) === holder.client) {
            this.clients.delete(key);
            this.lastUsed.delete(key);
            this.onClientEvict?.(key);
            this.scheduleFailure(key, holder.client?.permanentFailure ?? false);
            if (!this.shuttingDown) {
              // Strip ANSI/control sequences and collapse whitespace before the
              // reason reaches a TUI notification.
              const flat = sanitize(reason).replace(/\s+/g, " ").trim();
              const shortReason = flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
              this.notifyThrottled(key, ctx, `LSP ${rule.id}: ${shortReason}`);
            }
          }
        },
      });
    } catch (err) {
      this.scheduleFailure(key);
      this.notifyThrottled(key, ctx, `LSP ${rule.id} failed to start: ${(err as Error).message}`);
      return undefined;
    }
    holder.client = client;

    this.clients.set(key, client);
    this.allClients.add(client);
    this.lastUsed.set(key, Date.now());
    return client;
  }

  /**
   * Make sure `uri` is open on `client` with the current on-disk content:
   * `didOpen` when new, `didChange` only when the text actually differs.
   * Returns the text, or undefined when the file is too large or unreadable.
   */
  async ensureDocumentOpen(
    client: LspClient,
    uri: string,
    languageId: string,
    absolutePath: string,
    maxFileSizeBytes: number,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    try {
      const info = await stat(absolutePath);
      if (info.size > maxFileSizeBytes) return undefined;
      const text = await readFile(absolutePath, { encoding: "utf8", signal });
      if (!client.hasDocument(uri)) {
        client.didOpen(uri, languageId, text);
      } else if (client.getSyncedText(uri) !== text) {
        client.didChange(uri, text);
      }
      return text;
    } catch {
      return undefined;
    }
  }
}

const POOL_KEY = Symbol.for("pi-lsp-diag.pool.v1");

interface PoolGlobals {
  [POOL_KEY]?: LspPool;
}

/** The process-wide pool shared by the diagnostics and navigation extensions. */
export function getSharedPool(): LspPool {
  const globals = globalThis as PoolGlobals;
  if (!globals[POOL_KEY]) globals[POOL_KEY] = new LspPool();
  return globals[POOL_KEY];
}