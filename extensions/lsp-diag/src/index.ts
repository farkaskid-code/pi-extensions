/**
 * lsp-diag extension
 *
 * After a successful `write` or `edit` tool call, runs the appropriate language
 * server over stdio to collect diagnostics for the modified file and appends a
 * concise block to the tool result content.
 *
 * - Registers zero LLM tools and adds nothing to the system prompt.
 * - Shares the language-server pool with the `nav` extension (`src/nav.ts`),
 *   which is anchored on `globalThis` in `src/pool.ts`: one stdio process per
 *   (server, projectRoot), lazily spawned, evicted with exponential backoff,
 *   and closed after five minutes of inactivity.
 * - Project-local binaries and config are only used when the project is trusted.
 * - Invalid framing (oversized or missing `Content-Length`) evicts the client;
 *   an unparseable message body is skipped without desyncing the stream.
 * - Cold starts and slow diagnostics finish in the background instead of
 *   blocking the agent loop. In-time diagnostics are appended to the tool
 *   result; late diagnostics are appended as a custom entry and delivered as
 *   a steer message within the current agent loop.
 * - Kills every spawned LSP process when the last pool holder releases it
 *   (both extensions unloaded, e.g. on `session_shutdown`).
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`,
 * the stdio client in `src/client.ts`, the shared process pool in
 * `src/pool.ts`, and the TUI component in `src/components/diag-block.ts`.
 */

import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  isBashToolResult,
  isEditToolResult,
  isReadToolResult,
  isWriteToolResult,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { DiagBlock } from "./components/diag-block.ts";
import { getSharedPool } from "./pool.ts";
import { waitForInit } from "./lib/async.ts";
import { formatDiagnosticBlock, shortPath } from "./lib/format.ts";
import type { LspDiagnostic } from "./lib/lsp-types.ts";
import { BLOCKING_BUDGET_MS, INLINE_DIAG_BUDGET_MS } from "./lib/limits.ts";

/** Bash commands that run a project type checker directly. */
const MANUAL_CHECK_CMD = /\b(?:tsc|basedpyright|pyright|mypy|go\s+(?:build|vet|test)|cargo\s+check)\b/;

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
  const pool = getSharedPool();
  const holderId = Symbol("lsp-diag");

  // How many times in a row a server failed to publish anything at all.
  const silentTimeouts = new Map<string, number>();
  // Click-to-expand overrides, keyed by entry id, so the state survives the
  // component rebuilds pi performs on the global expand toggle or invalidate.
  const entryExpanded = new Map<string, boolean>();
  const background = new Set<Promise<void>>();
  const prewarmedRoots = new Set<string>();
  let manualCheckSeq = 0;

  const track = (task: Promise<void>) => {
    background.add(task);
    void task
      .catch(() => undefined)
      .finally(() => background.delete(task));
  };
  // Evicting a client clears its diagnostics-only state so it can re-warm later.
  const onEvict = (key: string) => {
    silentTimeouts.delete(key);
    prewarmedRoots.delete(key);
  };
  pool.onClientEvict = onEvict;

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

  pi.on("tool_result", async (event, ctx) => {
    if (pool.isShuttingDown) return;

    // Record manual type-check bash runs so stale in-flight background steers
    // do not duplicate errors the model already saw from the CLI checker.
    if (isBashToolResult(event)) {
      const cmd = typeof event.input.command === "string" ? event.input.command : "";
      if (MANUAL_CHECK_CMD.test(cmd)) manualCheckSeq++;
      return;
    }

    if (event.isError) return;

    // Fire-and-forget pre-warm on the first read of a matching source file so
    // the LSP server boots while the model is still reading/thinking.
    if (isReadToolResult(event)) {
      const readPath = typeof event.input.path === "string" ? event.input.path : undefined;
      if (!readPath) return;
      const absRead = resolve(ctx.cwd, readPath);
      track(
        (async () => {
          const target = await pool.resolveServerForFile(absRead, ctx);
          if (!target || pool.isShuttingDown) return;
          const key = pool.clientKey(target.picked.rule, target.projectRoot);
          if (prewarmedRoots.has(key)) return;
          prewarmedRoots.add(key);
          const client = pool.getOrCreateClient(target.picked, target.projectRoot, ctx.cwd, ctx);
          if (!client) return;
          await client.initialize(target.rootUri, target.projectRoot, pool.shutdownSignal);
        })(),
      );
      return;
    }

    // `ctx.signal` is a live getter that throws once the extension context is
    // stale; capture it once for the whole handler. Combine it with the
    // shutdown signal so background waits end promptly on session teardown.
    const turnSignal = ctx.signal;
    const signal = turnSignal
      ? AbortSignal.any([turnSignal, pool.shutdownSignal])
      : pool.shutdownSignal;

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

    // Global -> root-marker -> project-trusted resolution lives in the pool,
    // shared with the navigation extension.
    const target = await pool.resolveServerForFile(absolutePath, ctx);
    if (!target || pool.isShuttingDown) return;
    const { picked, projectRoot, rootUri, uri, ext } = target;
    const { rule } = picked;

    return pool.fileQueue.run(pool.queueKey(absolutePath), async () => {
      const editSeq = (pool.fileEdits.get(uri) ?? 0) + 1;
      pool.fileEdits.set(uri, editSeq);
      const startCheckSeq = manualCheckSeq;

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

      if (pool.isShuttingDown) return;

      const client = pool.getOrCreateClient(picked, projectRoot, ctx.cwd, ctx);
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
        const block = formatDiagnosticBlock(client.binaryName, diagnostics, filePath, {
          errorsOnly: true,
        });
        // Only clear backoff when a diagnostic block actually exists; an
        // empty/warning-only delivery must not reset the failure record.
        // Also only reset backoff when the server is still healthy; a crash
        // during delivery must not clear the failure record (delivery still
        // proceeds below).
        if (!block) return undefined;
        if (!client.isClosed) pool.failures.clear(pool.clientKey(rule, projectRoot));
        const summary = `${block.header}\n${block.body}`;
        silentTimeouts.delete(pool.clientKey(rule, projectRoot));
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
          // Drop stale steers if the file was edited again or the model already
          // ran a CLI type-checker while the background wait was in flight.
          if (pool.fileEdits.get(uri) !== editSeq || manualCheckSeq !== startCheckSeq) {
            return undefined;
          }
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

      // Evict a server that repeatedly fails to publish anything at all.
      const noteDiagnostics = (diagnostics: LspDiagnostic[], generation: number): void => {
        const key = pool.clientKey(rule, projectRoot);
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
      const initPromise = client.initialize(rootUri, projectRoot, pool.shutdownSignal);
      const initBudget = Math.min(rule.startupTimeoutMs, BLOCKING_BUDGET_MS);
      const initialized = await waitForInit(initPromise, initBudget);
      if (pool.isShuttingDown) return;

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
            if (pool.isShuttingDown || pool.fileEdits.get(uri) !== editSeq) return;
            const generation = updateDocument();
            const diagnostics = await client.waitForDiagnostics(
              uri,
              rule.diagnosticsWaitMs,
              signal,
              generation,
            );
            if (pool.isShuttingDown || pool.fileEdits.get(uri) !== editSeq) return;
            if (!signal?.aborted) noteDiagnostics(diagnostics, generation);
            deliver(diagnostics, true);
          })(),
        );
        return;
      }

      const generation = updateDocument();
      const budget = Math.min(rule.diagnosticsWaitMs, INLINE_DIAG_BUDGET_MS);
      const diagnostics = await client.waitForDiagnostics(uri, budget, signal, generation);
      const block = deliver(diagnostics, false);

      if (block) {
        // Keep the block in the tool result content so the model sees it.
        return { content: [...event.content, { type: "text", text: block }] };
      }

      // Already received a clean (or warning/info/hint-only) publish within the blocking budget.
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
            if (pool.isShuttingDown || pool.fileEdits.get(uri) !== editSeq) return;
            if (!signal?.aborted) noteDiagnostics(late, generation);
            deliver(late, true);
          })(),
        );
      } else if (!signal?.aborted) {
        noteDiagnostics(diagnostics, generation);
      }

      return;
    });
  });

  pi.on("session_start", () => {
    pool.acquire(holderId);
    pool.resetSession();
    silentTimeouts.clear();
    entryExpanded.clear();
    prewarmedRoots.clear();
    manualCheckSeq = 0;
  });

  pi.on("session_shutdown", async () => {
    if (pool.onClientEvict === onEvict) pool.onClientEvict = undefined;
    silentTimeouts.clear();
    entryExpanded.clear();
    // Tears down every shared LSP process once this is the last holder.
    await pool.release(holderId);
    await Promise.allSettled([...background]);
  });
}