/**
 * Minimal JSON-RPC / LSP stdio client. Spawns one server process, drives
 * `initialize`/`didOpen`/`didChange`, and collects per-file diagnostics via
 * push (`publishDiagnostics`) or pull (`textDocument/diagnostic`, LSP 3.17).
 *
 * Framing is delegated to `LspFrameParser`; process lifecycle here is the
 * risky area and is verified manually against a real language server, not
 * with mocks.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { basename } from "node:path";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { LspFrameParser } from "./lib/frame.ts";
import type {
  DocumentSymbol,
  HoverResult,
  Location,
  LocationLink,
  LspDiagnostic,
  Position,
  SymbolInformation,
} from "./lib/lsp-types.ts";
import {
  MAX_OPEN_DOCUMENTS,
  MAX_STDERR_BYTES,
  NAV_REQUEST_TIMEOUT_MS,
  SHUTDOWN_GRACE_MS,
} from "./lib/limits.ts";

interface PublishedDiagnostics {
  diagnostics: LspDiagnostic[];
  generation: number;
}

interface DiagWaiter {
  generation: number;
  resolve: (diagnostics: LspDiagnostic[]) => void;
  hardTimer: ReturnType<typeof setTimeout>;
  quietTimer?: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Extract the items of a `textDocument/diagnostic` response. Returns `undefined`
 * for an `unchanged` report, which carries no items of its own.
 */
function diagnosticItems(result: unknown): LspDiagnostic[] | undefined {
  if (!result || typeof result !== "object") return undefined;
  const report = result as { kind?: string; items?: unknown };
  if (report.kind !== "full") return undefined;
  return Array.isArray(report.items) ? (report.items as LspDiagnostic[]) : [];
}

export interface LspClientOptions {
  binary: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  quietMs: number;
  requestTimeoutMs: number;
  startupTimeoutMs: number;
  initializationOptions: unknown;
  settings: unknown;
  diagnosticsMode: "push" | "pull";
  onExit: (reason: string) => void;
}

export class LspClient {
  private readonly binary: string;
  private readonly proc: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly frames = new LspFrameParser();
  private readonly quietMs: number;
  private readonly requestTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly initializationOptions: unknown;
  private readonly settings: unknown;
  private readonly diagnosticsMode: "push" | "pull";
  private readonly onExit: (reason: string) => void;
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();
  private diagnosticsByUri = new Map<string, PublishedDiagnostics>();
  private docVersions = new Map<string, number>();
  private docGenerations = new Map<string, number>();
  /** Last text synced to each open document, to skip redundant `didChange`. */
  private syncedText = new Map<string, string>();
  private waiters = new Map<string, Set<DiagWaiter>>();
  private pullControllers = new Map<string, AbortController>();
  private initPromise: Promise<void> | undefined;
  private closed = false;
  /** Set when the server rejected `initialize`: retrying cannot help. */
  permanentFailure = false;
  private terminating = false;
  private stderrTail = "";
  private readonly stderrDecoder = new StringDecoder("utf8");
  private killTimer?: ReturnType<typeof setTimeout>;
  private rootUri?: string;
  private rootPath?: string;

  constructor(options: LspClientOptions) {
    this.binary = options.binary;
    this.quietMs = options.quietMs;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.startupTimeoutMs = options.startupTimeoutMs;
    this.initializationOptions = options.initializationOptions;
    this.settings = options.settings;
    this.diagnosticsMode = options.diagnosticsMode;
    this.onExit = options.onExit;

    this.proc = spawn(options.binary, options.args, {
      cwd: options.cwd,
      env: options.env,
      // `.cmd`/`.bat` shims on Windows cannot be executed directly. `shell: true`
      // makes Node build a `cmd.exe` command line, so the binary path and args
      // must be shell-safe; project-local binaries are gated on trust above.
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(options.binary),
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout?.on("data", (data: Buffer) => this.onStdout(data));
    this.proc.stderr?.on("data", (data: Buffer) => this.appendStderr(data));
    // A server can close stdin without exiting; an unhandled `error` event on
    // the stream would crash the whole pi process.
    this.proc.stdin?.on("error", (err) => this.fail(`LSP stdin failed: ${err.message}`));
    this.proc.on("error", (err) => this.fail(`LSP process failed: ${err.message}`));
    // `close` fires after stdio has drained, so final diagnostics are not lost.
    this.proc.on("close", (code, signal) =>
      this.fail(`LSP process exited (${signal ?? code ?? "unknown"})`),
    );
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Resolved binary name (used for the diagnostic block header). */
  get binaryName(): string {
    return basename(this.binary);
  }

  get stderr(): string {
    return this.stderrTail;
  }

  private appendStderr(data: Buffer): void {
    this.stderrTail = (this.stderrTail + this.stderrDecoder.write(data)).slice(-MAX_STDERR_BYTES);
  }

  private send(msg: unknown): boolean {
    if (this.closed || !this.proc.stdin?.writable) return false;
    let body: string;
    try {
      body = JSON.stringify(msg);
    } catch (err) {
      this.fail(`LSP serialize failed: ${(err as Error).message}`);
      return false;
    }
    const header = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`;
    try {
      this.proc.stdin.write(header + body);
      return true;
    } catch (err) {
      this.fail(`LSP write failed: ${(err as Error).message}`);
      return false;
    }
  }

  private request(
    method: string,
    params?: unknown,
    timeoutMs = this.requestTimeoutMs,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error("LSP client is closed"));
        return;
      }
      if (signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }

      const id = ++this.requestId;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`LSP request timed out: ${method}`));
      }, timeoutMs);
      const onAbort = () => {
        cleanup();
        reject(new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });

      if (!this.send({ jsonrpc: "2.0", id, method, params })) {
        cleanup();
        reject(new Error("LSP client is closed"));
      }
    });
  }

  private notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private respond(id: number | string, result: unknown): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  private respondError(id: number | string, code: number, message: string): void {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private onStdout(data: Buffer): void {
    if (this.closed) return;
    for (const outcome of this.frames.feed(data)) {
      if (outcome.type === "error") {
        this.fail(outcome.reason);
        return;
      }
      if (outcome.type === "malformed") continue;
      try {
        this.onMessage(outcome.msg);
      } catch (err) {
        this.fail(`LSP message handling failed: ${(err as Error).message}`);
        return;
      }
    }
  }

  private onMessage(msg: unknown): void {
    if (!msg || typeof msg !== "object") return;
    const m = msg as {
      id?: number | string;
      error?: { message?: string };
      result?: unknown;
      method?: string;
      params?: unknown;
    };

    // Response to one of our requests.
    if (m.id !== undefined && m.method === undefined) {
      if (typeof m.id === "number") {
        const pending = this.pending.get(m.id);
        if (pending) {
          if (m.error) pending.reject(new Error(m.error.message ?? "LSP error"));
          else pending.resolve(m.result);
        }
      }
      return;
    }

    // Server -> client request.
    if (m.method && m.id !== undefined) {
      this.handleServerRequest(m.id, m.method, m.params);
      return;
    }

    if (m.method === "textDocument/publishDiagnostics") {
      const params = m.params as
        | { uri?: string; diagnostics?: LspDiagnostic[]; version?: number }
        | undefined;
      if (params?.uri) this.onDiagnostics(params.uri, params.diagnostics ?? [], params.version);
    }
  }

  private handleServerRequest(id: number | string, method: string, params: unknown): void {
    switch (method) {
      case "workspace/configuration": {
        const rawItems = (params as { items?: unknown } | undefined)?.items;
        const items = Array.isArray(rawItems) ? (rawItems as Array<{ section?: string }>) : [];
        this.respond(
          id,
          items.map((item) => this.settingsForConfiguration(item?.section)),
        );
        return;
      }
      case "workspace/workspaceFolders":
        this.respond(
          id,
          this.rootUri ? [{ uri: this.rootUri, name: this.rootPath ?? this.rootUri }] : null,
        );
        return;
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "window/showMessageRequest":
        this.respond(id, null);
        return;
      case "workspace/diagnostic/refresh": {
        // The server's view changed (config, dependencies): re-pull every open
        // document so waiters see the new result.
        this.respond(id, null);
        if (this.diagnosticsMode === "pull") {
          for (const [uri, generation] of this.docGenerations) {
            this.pullDiagnostics(uri, generation);
          }
        }
        return;
      }
      default:
        this.respondError(id, -32601, `Method not found: ${method}`);
    }
  }

  private settingsForConfiguration(section?: string): unknown {
    const settings = this.settings;
    if (!settings || typeof settings !== "object") return null;
    if (!section || typeof section !== "string") return settings;
    let current: unknown = settings;
    for (const part of section.split(".")) {
      if (!current || typeof current !== "object") return null;
      current = (current as Record<string, unknown>)[part];
    }
    return current ?? null;
  }

  private onDiagnostics(uri: string, diagnostics: LspDiagnostic[], version?: number): void {
    if (!Array.isArray(diagnostics)) return;
    // Ignore workspace-wide publishes for documents we are not tracking.
    if (!this.docVersions.has(uri) && !this.waiters.has(uri)) return;

    const currentVersion = this.docVersions.get(uri);
    // Ignore a late publish from an older document version.
    if (version !== undefined && currentVersion !== undefined && version < currentVersion) return;

    this.storeDiagnostics(uri, diagnostics, this.docGenerations.get(uri) ?? 0);
  }

  /**
   * Record a diagnostic batch and hand it to any waiter for this generation.
   * `immediate` skips the quiet period: a pull response is already final.
   */
  private storeDiagnostics(
    uri: string,
    diagnostics: LspDiagnostic[],
    generation: number,
    immediate = false,
  ): void {
    this.diagnosticsByUri.set(uri, { diagnostics, generation });

    const waiters = this.waiters.get(uri);
    if (!waiters) return;
    for (const waiter of [...waiters]) {
      if (waiter.generation < generation) {
        // Superseded by a newer edit; never deliver stale diagnostics.
        this.resolveWaiter(uri, waiter, []);
        continue;
      }
      if (waiter.generation > generation) continue;
      if (immediate) {
        this.resolveWaiter(uri, waiter, diagnostics);
        continue;
      }
      if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
      waiter.quietTimer = setTimeout(() => {
        this.resolveWaiter(uri, waiter, diagnostics);
      }, this.quietMs);
    }
  }

  /**
   * Ask a pull-mode server for this document's diagnostics (LSP 3.17).
   * No `previousResultId` is sent, so the server must answer with a full report.
   */
  private pullDiagnostics(uri: string, generation: number): void {
    if (this.closed || this.diagnosticsMode !== "pull") return;
    // A newer edit supersedes the previous pull; cancel it instead of leaving
    // several requests in flight for a slow server.
    this.pullControllers.get(uri)?.abort();
    const controller = new AbortController();
    this.pullControllers.set(uri, controller);
    void this.request(
      "textDocument/diagnostic",
      { textDocument: { uri } },
      this.requestTimeoutMs,
      controller.signal,
    )
      .then((result) => {
        if (this.closed || controller.signal.aborted) return;
        // A newer edit superseded this request; its own pull will answer.
        if (!this.isCurrentGeneration(uri, generation)) return;
        const items = diagnosticItems(result);
        if (items) this.storeDiagnostics(uri, items, generation, true);
      })
      .catch(() => {
        // A failed pull leaves the document without diagnostics; the silent
        // timeout counter in the caller decides whether to evict the server.
      })
      .finally(() => {
        if (this.pullControllers.get(uri) === controller) this.pullControllers.delete(uri);
      });
  }

  private resolveWaiter(uri: string, waiter: DiagWaiter, diagnostics: LspDiagnostic[]): void {
    clearTimeout(waiter.hardTimer);
    if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
    if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
    const waiters = this.waiters.get(uri);
    if (waiters) {
      waiters.delete(waiter);
      if (waiters.size === 0) this.waiters.delete(uri);
    }
    waiter.resolve(diagnostics);
  }

  private resolveAllWaiters(uri: string, diagnostics: LspDiagnostic[]): void {
    const waiters = this.waiters.get(uri);
    if (!waiters) return;
    this.waiters.delete(uri);
    for (const waiter of waiters) {
      clearTimeout(waiter.hardTimer);
      if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
      if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      waiter.resolve(diagnostics);
    }
  }

  initialize(rootUri: string, rootPath: string, signal?: AbortSignal): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await this.request(
          "initialize",
          {
            processId: process.pid,
            rootUri,
            // basedpyright (1.40.x) ignores `rootUri`; its initialize handler
            // only honours `rootPath` (or `workspaceFolders`).
            rootPath,
            workspaceFolders: [{ uri: rootUri, name: basename(rootPath) }],
            capabilities: {
              workspace: {
                configuration: true,
                workspaceFolders: true,
                ...(this.diagnosticsMode === "pull"
                  ? { diagnostics: { refreshSupport: true } }
                  : {}),
              },
              textDocument: {
                synchronization: { didSave: true },
                // Some servers (notably typescript-language-server) only publish
                // diagnostics when the client advertises support for them.
                publishDiagnostics: { relatedInformation: true, versionSupport: true },
                // Navigation capabilities shared with the `nav` extension.
                documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                definition: { linkSupport: true },
                references: {},
                hover: { contentFormat: ["markdown", "plaintext"] },
                // LSP 3.17 pull diagnostics, used by TypeScript 7's native server.
                ...(this.diagnosticsMode === "pull"
                  ? { diagnostic: { dynamicRegistration: true, relatedDocumentSupport: true } }
                  : {}),
              },
              window: { workDoneProgress: true },
            },
            initializationOptions: this.initializationOptions,
          },
          this.startupTimeoutMs,
          signal,
        );
        // Only record roots after a successful initialize; a failed attempt
        // must not leave stale roots for `workspace/workspaceFolders`.
        this.rootUri = rootUri;
        this.rootPath = rootPath;
        this.notify("initialized", {});
        if (
          this.settings &&
          typeof this.settings === "object" &&
          Object.keys(this.settings).length > 0
        ) {
          this.notify("workspace/didChangeConfiguration", { settings: this.settings });
        }
      })();
      // Allow a later attempt to re-initialize after a failure.
      this.initPromise.catch(() => {
        this.initPromise = undefined;
      });
    }
    return this.initPromise;
  }

  private trackDocument(uri: string): void {
    if (this.docVersions.has(uri)) return;
    if (this.docVersions.size >= MAX_OPEN_DOCUMENTS) {
      const oldest = this.docVersions.keys().next().value;
      if (oldest !== undefined) this.didClose(oldest);
    }
  }

  didOpen(uri: string, languageId: string, text: string): number {
    this.trackDocument(uri);
    this.resolveAllWaiters(uri, []);
    this.docVersions.set(uri, 1);
    const generation = (this.docGenerations.get(uri) ?? 0) + 1;
    this.docGenerations.set(uri, generation);
    this.diagnosticsByUri.delete(uri);
    this.syncedText.set(uri, text);
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
    this.pullDiagnostics(uri, generation);
    return generation;
  }

  didChange(uri: string, text: string): number {
    this.resolveAllWaiters(uri, []);
    const version = (this.docVersions.get(uri) ?? 0) + 1;
    // Refresh insertion order so `trackDocument` evicts the least recently used.
    this.docVersions.delete(uri);
    this.docVersions.set(uri, version);
    const generation = (this.docGenerations.get(uri) ?? 0) + 1;
    this.docGenerations.set(uri, generation);
    this.diagnosticsByUri.delete(uri);
    this.syncedText.set(uri, text);
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
    this.pullDiagnostics(uri, generation);
    return generation;
  }

  didClose(uri: string): void {
    this.pullControllers.get(uri)?.abort();
    this.pullControllers.delete(uri);
    this.docVersions.delete(uri);
    this.docGenerations.delete(uri);
    this.diagnosticsByUri.delete(uri);
    this.syncedText.delete(uri);
    this.resolveAllWaiters(uri, []);
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  didSave(uri: string, text?: string): void {
    this.notify("textDocument/didSave", {
      textDocument: { uri },
      ...(text !== undefined ? { text } : {}),
    });
  }

  /** True when the document has already been opened to this LSP. */
  hasDocument(uri: string): boolean {
    return this.docVersions.has(uri);
  }

  /** The text most recently sent to this LSP for `uri`, if any. */
  getSyncedText(uri: string): string | undefined {
    return this.syncedText.get(uri);
  }

  /** Symbol outline for a document (`textDocument/documentSymbol`). */
  async documentSymbols(
    uri: string,
    signal?: AbortSignal,
  ): Promise<Array<DocumentSymbol | SymbolInformation>> {
    const res = await this.request(
      "textDocument/documentSymbol",
      { textDocument: { uri } },
      NAV_REQUEST_TIMEOUT_MS,
      signal,
    );
    return Array.isArray(res) ? (res as Array<DocumentSymbol | SymbolInformation>) : [];
  }

  /** Go-to-definition (`textDocument/definition`). */
  async definition(
    uri: string,
    position: Position,
    signal?: AbortSignal,
  ): Promise<Location | Location[] | LocationLink[] | null> {
    const res = await this.request(
      "textDocument/definition",
      { textDocument: { uri }, position },
      NAV_REQUEST_TIMEOUT_MS,
      signal,
    );
    return (res as Location | Location[] | LocationLink[] | null) ?? null;
  }

  /** Find references (`textDocument/references`). */
  async references(
    uri: string,
    position: Position,
    includeDeclaration = true,
    signal?: AbortSignal,
  ): Promise<Location[] | null> {
    const res = await this.request(
      "textDocument/references",
      { textDocument: { uri }, position, context: { includeDeclaration } },
      NAV_REQUEST_TIMEOUT_MS,
      signal,
    );
    return Array.isArray(res) ? (res as Location[]) : null;
  }

  /** Hover type info (`textDocument/hover`). */
  async hover(uri: string, position: Position, signal?: AbortSignal): Promise<HoverResult | null> {
    const res = await this.request(
      "textDocument/hover",
      { textDocument: { uri }, position },
      NAV_REQUEST_TIMEOUT_MS,
      signal,
    );
    return (res as HoverResult | null) ?? null;
  }

  /** True when the server published diagnostics for this generation. */
  hasPublished(uri: string, generation: number): boolean {
    const stored = this.diagnosticsByUri.get(uri);
    return !!stored && stored.generation >= generation;
  }

  /** True when no newer edit has superseded this generation. */
  isCurrentGeneration(uri: string, generation: number): boolean {
    return (this.docGenerations.get(uri) ?? 0) === generation;
  }

  /**
   * Resolve with diagnostics published for `uri` after the current document
   * generation. Resolves after a quiet period, on timeout, or on abort. On
   * timeout it returns only diagnostics from the current generation, never a
   * stale batch from a previous edit.
   */
  waitForDiagnostics(
    uri: string,
    timeoutMs: number,
    signal?: AbortSignal,
    generation = this.docGenerations.get(uri) ?? 0,
  ): Promise<LspDiagnostic[]> {
    return new Promise((resolve) => {
      if (this.closed || signal?.aborted) {
        resolve([]);
        return;
      }

      // A newer edit already superseded this generation.
      if (generation < (this.docGenerations.get(uri) ?? 0)) {
        resolve([]);
        return;
      }

      // Diagnostics may have arrived before the waiter was registered (servers
      // often publish immediately after `didOpen`). Reuse them when fresh.
      const stored = this.diagnosticsByUri.get(uri);
      if (stored && stored.generation >= generation) {
        resolve(stored.diagnostics);
        return;
      }

      const waiter: DiagWaiter = {
        generation,
        resolve,
        hardTimer: setTimeout(() => {
          const stored = this.diagnosticsByUri.get(uri);
          const fresh = stored && stored.generation >= generation ? stored.diagnostics : [];
          this.resolveWaiter(uri, waiter, fresh);
        }, timeoutMs),
        signal,
      };

      const waiters = this.waiters.get(uri) ?? new Set<DiagWaiter>();
      waiters.add(waiter);
      this.waiters.set(uri, waiters);

      const onAbort = () => this.resolveWaiter(uri, waiter, []);
      waiter.onAbort = onAbort;
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    const error = new Error(reason);

    for (const pending of [...this.pending.values()]) pending.reject(error);
    this.pending.clear();

    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.hardTimer);
        if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
        if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
        waiter.resolve([]);
      }
    }
    this.waiters.clear();

    this.dispose();
    this.terminate();
    const detail = this.stderrTail.trim();
    try {
      this.onExit(detail ? `${reason}: ${detail}` : reason);
    } catch {
      // A failing exit callback must not crash the transport.
    }
  }

  private dispose(): void {
    this.proc.stdout?.removeAllListeners();
    this.proc.stderr?.removeAllListeners();
    // Keep the stdin `error` listener: a late write can still emit EPIPE.
    const tail = this.stderrDecoder.end();
    if (tail) this.stderrTail = (this.stderrTail + tail).slice(-MAX_STDERR_BYTES);
    for (const controller of this.pullControllers.values()) controller.abort();
    this.pullControllers.clear();
    this.diagnosticsByUri.clear();
    this.docVersions.clear();
    this.docGenerations.clear();
    this.syncedText.clear();
    this.waiters.clear();
    this.frames.reset();
  }

  /** Ensure the child process is gone, escalating to SIGKILL after a grace period. */
  private terminate(): void {
    if (this.terminating) return;
    this.terminating = true;
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;

    try {
      this.proc.kill("SIGTERM");
    } catch {
      return;
    }
    this.killTimer = setTimeout(() => {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }, SHUTDOWN_GRACE_MS);
    this.killTimer.unref?.();
    this.proc.once("exit", () => {
      if (this.killTimer) {
        clearTimeout(this.killTimer);
        this.killTimer = undefined;
      }
    });
  }

  close(reason = "LSP client closed"): void {
    if (this.closed) {
      this.terminate();
      return;
    }
    this.fail(reason);
  }

  async shutdown(): Promise<void> {
    if (this.closed) {
      this.terminate();
      return;
    }
    // Best-effort graceful shutdown, then SIGTERM, then SIGKILL.
    this.send({ jsonrpc: "2.0", id: ++this.requestId, method: "shutdown", params: null });
    this.send({ jsonrpc: "2.0", method: "exit", params: null });

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish();
      }, SHUTDOWN_GRACE_MS);
      this.proc.once("exit", finish);
      // The process may have exited between the `closed` check and the listener
      // registration above.
      if (this.closed || this.proc.exitCode !== null || this.proc.signalCode !== null) finish();
      try {
        this.proc.kill("SIGTERM");
      } catch {
        finish();
      }
    });

    this.fail("LSP client shut down");
  }
}