/**
 * lsp-diag extension
 *
 * After a successful `write` or `edit` tool call, runs the appropriate language
 * server over stdio to collect diagnostics for the modified file and appends a
 * concise block to the tool result content.
 *
 * - Registers zero LLM tools and adds nothing to the system prompt.
 * - Spawns (lazily) and reuses exactly one stdio LSP process per
 *   (server, projectRoot). Servers come from a single ordered rule list,
 *   gated on project files. Binaries are resolved from the project's virtual
 *   environment / node_modules/.bin (trusted projects only), then PATH, then
 *   user toolchain directories.
 * - Project-local binaries and config are only used when the project is trusted.
 * - Failed clients are evicted and retried with exponential backoff.
 * - Idle clients are closed after five minutes of inactivity.
 * - Invalid framing (oversized or missing `Content-Length`) evicts the client;
 *   an unparseable message body is skipped without desyncing the stream.
 * - Cold starts and slow diagnostics finish in the background instead of
 *   blocking the agent loop. In-time diagnostics are appended to the tool
 *   result; late diagnostics are appended as a custom entry and delivered as
 *   a steer message within the current agent loop.
 * - Kills every spawned LSP process on `session_shutdown`.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`,
 * the stdio client in `src/client.ts`, and the TUI component in
 * `src/components/diag-block.ts`.
 */

import { stat, readFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isEditToolResult,
  isWriteToolResult,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { DiagBlock } from "./components/diag-block.ts";
import { LspClient } from "./client.ts";
import { SerialQueue, waitForInit } from "./lib/async.ts";
import { mergeRules, ruleMatches } from "./lib/config.ts";
import { CONFIG_MARKER, getGlobalServers, getProjectServers } from "./lib/config-io.ts";
import { FailureTracker } from "./lib/failures.ts";
import { formatDiagnosticBlock, sanitize, shortPath } from "./lib/format.ts";
import type { LspDiagnostic } from "./lib/lsp-types.ts";
import {
  BLOCKING_BUDGET_MS,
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

interface DiagEntryData {
  header?: string;
  body?: string;
  binary?: string;
  file?: string;
  errors?: number;
  warnings?: number;
  /** Legacy fields from entries written before the header/body split. */
  summary?: string;
  hasErrors?: boolean;
}

export default function (pi: ExtensionAPI) {
  // One LSP process per (language, projectRoot).
  const clients = new Map<string, LspClient>();
  // Every live client, including ones evicted from `clients` (idle/crash).
  const allClients = new Set<LspClient>();
  const failures = new FailureTracker();
  const notified = new Map<string, number>();
  const lastUsed = new Map<string, number>();
  const silentTimeouts = new Map<string, number>();
  // Click-to-expand overrides, keyed by entry id, so the state survives the
  // component rebuilds pi performs on the global expand toggle or invalidate.
  const entryExpanded = new Map<string, boolean>();
  const fileQueue = new SerialQueue();
  // Monotonic edit sequence per file URI so a slow cold-start background task
  // never overwrites the LSP buffer with stale content after a newer edit.
  const fileEdits = new Map<string, number>();
  const background = new Set<Promise<void>>();
  let shuttingDown = false;
  let lastSweep = 0;
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  let shutdownController = new AbortController();

  // Custom entries are TUI-only and do not participate in LLM context.
  pi.registerEntryRenderer<DiagEntryData>("lsp-diag", (entry, options, theme) => {
    const data = entry.data;
    if (!data) return undefined;

    // Entries written before the header/body split stored one `summary` string.
    const body =
      data.body ?? (data.summary ? data.summary.split("\n").slice(1).join("\n") : undefined);
    if (!body) return undefined;

    const hasCounts = data.errors !== undefined || data.warnings !== undefined;
    const errors = data.errors ?? 0;
    const warnings = data.warnings ?? 0;
    const headerColor =
      errors > 0 ? "error" : warnings > 0 ? "warning" : data.hasErrors ? "error" : "warning";

    const label = data.binary ?? "LSP diagnostics";
    // File path in dim, matching how tool call headers display their path.
    const displayFile = data.file ? shortPath(data.file) : "";
    const left = displayFile
      ? `${theme.fg(headerColor, label)} ${theme.fg("dim", displayFile)}`
      : theme.fg(headerColor, label);
    const counts: string[] = [];
    if (hasCounts && errors > 0) {
      counts.push(theme.fg("error", `${errors} error${errors === 1 ? "" : "s"}`));
    }
    if (hasCounts && warnings > 0) {
      counts.push(theme.fg("warning", `${warnings} warning${warnings === 1 ? "" : "s"}`));
    }
    let right = counts.join(theme.fg("dim", " · "));
    if (!hasCounts) {
      right = data.hasErrors ? theme.fg("error", "error") : theme.fg("warning", "warning");
    }

    const lines = body
      .split("\n")
      .map((line) => line.replace(/^\s+/, "").replace(/\t/g, "    "))
      .filter((line) => line.length > 0)
      .map((line) => theme.fg("dim", line));

    const expandHint = options.keyHint("app.tools.expand", "to expand");
    const expanded = entryExpanded.get(entry.id) ?? options.expanded;
    return new DiagBlock(theme, left, right, lines, 1, expanded, expandHint, (next) => {
      entryExpanded.set(entry.id, next);
    });
  });

  function clientKey(rule: PickedServer["rule"], projectRoot: string): string {
    return JSON.stringify([rule.id, projectRoot]);
  }

  function notifyThrottled(key: string, ctx: ExtensionContext, message: string): void {
    const now = Date.now();
    const last = notified.get(key) ?? 0;
    if (now - last < NOTIFY_COOLDOWN_MS) return;
    notified.set(key, now);
    try {
      ctx.ui.notify(message, "warning");
    } catch {
      // A stale extension context must not break the transport.
    }
  }

  /** Close clients that have not been used for a while, bounded by a periodic sweep. */
  function sweepIdleClients(now: number): void {
    if (now - lastSweep < IDLE_SWEEP_INTERVAL_MS) return;
    lastSweep = now;
    for (const [key, client] of clients) {
      const used = lastUsed.get(key) ?? 0;
      if (now - used <= IDLE_TIMEOUT_MS) continue;
      clients.delete(key);
      lastUsed.delete(key);
      silentTimeouts.delete(key);
      client.close();
    }
  }

  function startSweepTimer(): void {
    if (sweepTimer) return;
    sweepTimer = setInterval(() => sweepIdleClients(Date.now()), IDLE_SWEEP_INTERVAL_MS);
    sweepTimer.unref?.();
  }

  function stopSweepTimer(): void {
    if (!sweepTimer) return;
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }

  function scheduleFailure(key: string, permanent = false): void {
    if (shuttingDown) return;
    failures.schedule(key, permanent);
  }

  function getOrCreateClient(
    picked: PickedServer,
    projectRoot: string,
    cwd: string,
    ctx: ExtensionContext,
  ): LspClient | undefined {
    if (shuttingDown) return undefined;
    sweepIdleClients(Date.now());

    const { rule, binary } = picked;
    const key = clientKey(rule, projectRoot);
    const existing = clients.get(key);
    if (existing) {
      if (!existing.isClosed) {
        lastUsed.set(key, Date.now());
        return existing;
      }
      clients.delete(key);
      lastUsed.delete(key);
    }

    if (failures.blocked(key)) return undefined;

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
          if (holder.client) allClients.delete(holder.client);
          if (clients.get(key) === holder.client) {
            clients.delete(key);
            lastUsed.delete(key);
            silentTimeouts.delete(key);
            scheduleFailure(key, holder.client?.permanentFailure ?? false);
            if (!shuttingDown) {
              // Strip ANSI/control sequences and collapse whitespace before the
              // reason reaches a TUI notification.
              const flat = sanitize(reason).replace(/\s+/g, " ").trim();
              const shortReason = flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
              notifyThrottled(key, ctx, `LSP ${rule.id}: ${shortReason}`);
            }
          }
        },
      });
    } catch (err) {
      scheduleFailure(key);
      notifyThrottled(key, ctx, `LSP ${rule.id} failed to start: ${(err as Error).message}`);
      return undefined;
    }
    holder.client = client;

    clients.set(key, client);
    allClients.add(client);
    lastUsed.set(key, Date.now());
    return client;
  }

  pi.on("tool_result", async (event, ctx) => {
    if (event.isError || shuttingDown) return;

    // `ctx.signal` is a live getter that throws once the extension context is
    // stale; capture it once for the whole handler. Combine it with the
    // shutdown signal so background waits end promptly on session teardown.
    const turnSignal = ctx.signal;
    const signal = turnSignal
      ? AbortSignal.any([turnSignal, shutdownController.signal])
      : shutdownController.signal;

    let filePath: string | undefined;
    let content: string | undefined;

    if (isWriteToolResult(event)) {
      if (typeof event.input.path === "string") filePath = event.input.path;
      if (typeof event.input.content === "string") content = event.input.content;
    } else if (isEditToolResult(event)) {
      if (typeof event.input.path === "string") filePath = event.input.path;
    } else {
      return;
    }

    if (!filePath) return;

    const absolutePath = resolve(ctx.cwd, filePath);
    const ext = extname(absolutePath).toLowerCase();
    const cwdTrusted = ctx.isProjectTrusted();

    // 1. User-level rules, used to locate the project root before any
    //    project-local config can be read.
    const globalServers = await getGlobalServers();
    if (shuttingDown) return;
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
    const projectTrusted = cwdTrusted && sameLineage(ctx.cwd, projectRoot);

    // 3. Project-local config may add or override rules; trusted projects only.
    const servers = projectTrusted
      ? [...globalServers, ...(await getProjectServers(projectRoot))]
      : globalServers;
    if (shuttingDown) return;

    const rules = mergeRules(servers);
    const picked = await pickRule(absolutePath, rules, projectRoot, projectTrusted);
    if (!picked) {
      // A rule claims this file (and its project prerequisites are met) but no binary is installed.
      const claimed = rules.filter(
        (rule) =>
          ruleMatches(rule, ext, basename(absolutePath)) && satisfiesRequires(rule, projectRoot),
      );
      if (claimed.length > 0) {
        notifyThrottled(
          `missing:${claimed.map((rule) => rule.id).join(",")}`,
          ctx,
          `LSP: no ${claimed.flatMap((rule) => rule.binaries).join(" or ")} binary found`,
        );
      }
      return;
    }
    const { rule } = picked;

    const uri = pathToFileURL(absolutePath).toString();
    const rootUri = pathToFileURL(projectRoot).toString();

    return fileQueue.run(
      process.platform === "win32" ? absolutePath.toLowerCase() : absolutePath,
      async () => {
        const editSeq = (fileEdits.get(uri) ?? 0) + 1;
        fileEdits.set(uri, editSeq);

        // For edits we don't have the full new content in the event, so read the
        // (already-updated) file from disk. For writes we use the content passed
        // in, which is exactly what was written. Check the size before spawning a
        // server so oversized files do not start a process.
        let text: string;
        if (content !== undefined) {
          if (Buffer.byteLength(content, "utf8") > rule.maxFileSizeBytes) return;
          text = content;
        } else {
          try {
            const info = await stat(absolutePath);
            if (info.size > rule.maxFileSizeBytes) return;
            text = await readFile(absolutePath, { encoding: "utf8", signal });
          } catch {
            return; // cannot read the updated file -> skip
          }
        }

        if (shuttingDown) return;

        const client = getOrCreateClient(picked, projectRoot, ctx.cwd, ctx);
        if (!client) return;

        const updateDocument = (): number => {
          // Use incremental `didChange` with the full new text. basedpyright (and
          // every other supported server) accepts the standard `contentChanges`
          // payload, so a full close+open is unnecessary and forces a re-parse.
          let generation: number;
          if (client.hasDocument(uri)) {
            generation = client.didChange(uri, text);
          } else {
            generation = client.didOpen(uri, rule.languageIdFor(ext), text);
          }
          client.didSave(uri);
          return generation;
        };

        const deliver = (diagnostics: LspDiagnostic[], late: boolean): string | undefined => {
          // Only reset backoff when the server is still healthy; a crash during
          // delivery must not clear the failure record.
          if (!client.isClosed) failures.clear(clientKey(rule, projectRoot));
          const block = formatDiagnosticBlock(client.binaryName, diagnostics, filePath);
          if (!block) return undefined;
          const summary = `${block.header}\n${block.body}`;
          silentTimeouts.delete(clientKey(rule, projectRoot));
          try {
            pi.appendEntry<DiagEntryData>("lsp-diag", {
              header: block.header,
              body: block.body,
              binary: client.binaryName,
              file: filePath,
              errors: block.errors,
              warnings: block.warnings,
            });
          } catch {
            // A stale extension context must not break the tool result.
          }
          if (late) {
            // Deliver within the current agent loop rather than waiting for the
            // next user prompt.
            try {
              pi.sendMessage(
                {
                  customType: "lsp-diag",
                  content: summary,
                  display: false,
                  details: { summary, binary: client.binaryName },
                },
                { deliverAs: "steer" },
              );
            } catch {
              // ignore stale context
            }
          }
          return summary;
        };

        const track = (task: Promise<void>) => {
          background.add(task);
          void task
            .catch(() => undefined)
            .finally(() => background.delete(task));
        };

        // Evict a server that repeatedly fails to publish anything at all.
        const noteDiagnostics = (diagnostics: LspDiagnostic[], generation: number): void => {
          const key = clientKey(rule, projectRoot);
          if (diagnostics.length > 0 || client.hasPublished(uri, generation)) {
            silentTimeouts.delete(key);
            return;
          }
          if (!client.isCurrentGeneration(uri, generation)) return;
          const count = (silentTimeouts.get(key) ?? 0) + 1;
          if (count >= 5) {
            silentTimeouts.delete(key);
            client.close(
              `no diagnostics after 5 edits (${rule.binaries[0]} may be misconfigured)`,
            );
          } else {
            silentTimeouts.set(key, count);
          }
        };

        // Do not block the agent loop on a cold server start. If initialization is
        // not ready within the budget, finish the work in the background.
        const initPromise = client.initialize(rootUri, projectRoot, shutdownController.signal);
        const initBudget = Math.min(rule.startupTimeoutMs, BLOCKING_BUDGET_MS);
        const initialized = await waitForInit(initPromise, initBudget);
        if (shuttingDown) return;

        if (!initialized) {
          track(
            (async () => {
              try {
                await initPromise;
              } catch (err) {
                // Surface the server's own reason instead of a generic "closed".
                client.permanentFailure = true;
                client.close(`failed to initialize: ${(err as Error).message}`);
                return;
              }
              if (shuttingDown || fileEdits.get(uri) !== editSeq) return;
              const generation = updateDocument();
              const diagnostics = await client.waitForDiagnostics(
                uri,
                rule.diagnosticsWaitMs,
                signal,
                generation,
              );
              if (shuttingDown) return;
              if (!signal?.aborted) noteDiagnostics(diagnostics, generation);
              deliver(diagnostics, true);
            })(),
          );
          return;
        }

        const generation = updateDocument();
        const budget = Math.min(rule.diagnosticsWaitMs, BLOCKING_BUDGET_MS);
        const diagnostics = await client.waitForDiagnostics(uri, budget, signal, generation);
        const block = deliver(diagnostics, false);

        if (block) {
          // Keep the block in the tool result content so the model sees it.
          return { content: [...event.content, { type: "text", text: block }] };
        }

        // Already received a clean (or info/hint-only) publish within the blocking budget.
        if (client.hasPublished(uri, generation)) {
          if (!signal?.aborted) noteDiagnostics(diagnostics, generation);
          return;
        }

        // Not ready within the blocking budget: keep waiting in the background and
        // deliver the result when it arrives.
        if (rule.diagnosticsWaitMs > budget && !signal?.aborted) {
          const remaining = rule.diagnosticsWaitMs - budget;
          track(
            (async () => {
              const late = await client.waitForDiagnostics(uri, remaining, signal, generation);
              if (shuttingDown) return;
              if (!signal?.aborted) noteDiagnostics(late, generation);
              deliver(late, true);
            })(),
          );
        } else if (!signal?.aborted) {
          noteDiagnostics(diagnostics, generation);
        }

        return;
      },
    );
  });

  pi.on("session_start", () => {
    shuttingDown = false;
    shutdownController = new AbortController();
    lastSweep = 0;
    failures.reset();
    notified.clear();
    silentTimeouts.clear();
    entryExpanded.clear();
    fileEdits.clear();
    clearCaches();
    startSweepTimer();
  });

  pi.on("session_shutdown", async () => {
    shuttingDown = true;
    shutdownController.abort();
    stopSweepTimer();
    const shutdowns = [...allClients].map((client) => client.shutdown());
    allClients.clear();
    clients.clear();
    lastUsed.clear();
    silentTimeouts.clear();
    failures.reset();
    fileQueue.reset();
    fileEdits.clear();
    await Promise.allSettled(shutdowns);
    await Promise.allSettled([...background]);
  });
}