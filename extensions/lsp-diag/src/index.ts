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
 */

import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import {
  isEditToolResult,
  isWriteToolResult,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

// ---------------------------------------------------------------------------
// Limits and timeouts
// ---------------------------------------------------------------------------

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_STDERR_BYTES = 4 * 1024;
const MAX_DIAGNOSTIC_LINES = 15;
const MAX_DIAGNOSTIC_MESSAGE = 500;
const MAX_OPEN_DOCUMENTS = 100;
const DEFAULT_MAX_FILE_SIZE = 2 * 1024 * 1024;
const DEFAULT_STARTUP_TIMEOUT_MS = 10000;
const DEFAULT_DIAGNOSTICS_WAIT_MS = 3000;
const DEFAULT_QUIET_MS = 200;
const REQUEST_TIMEOUT_MS = 15000;
const BLOCKING_BUDGET_MS = 400;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 60000;
const SHUTDOWN_GRACE_MS = 2000;
const CONFIG_TTL_MS = 5000;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const IDLE_SWEEP_INTERVAL_MS = 60 * 1000;
const NOTIFY_COOLDOWN_MS = 60 * 1000;
const PERMANENT_RETRY_MS = 30 * 60 * 1000;
/** Node clamps `setTimeout` above this to 1ms, so config values must not exceed it. */
const MAX_TIMEOUT_MS = 5 * 60 * 1000;
const BINARY_CACHE_TTL_MS = 60 * 1000;
/** Minimum gap between a diagnostic row's left label and its right-aligned status. */
const ROW_GAP = 5;

// ---------------------------------------------------------------------------
// Language -> LSP mapping
// ---------------------------------------------------------------------------

interface ServerRule {
  /** Stable identity. A config entry with the same id overrides this rule. */
  id: string;
  /** File extensions claimed by this rule, lower-case and dot-prefixed. */
  extensions: string[];
  /** Exact file names claimed by this rule (e.g. `Dockerfile`). */
  filenames?: string[];
  /** Files that must exist at the project root for this rule to be eligible. */
  requires?: string[];
  /** Candidate binaries, in priority order. */
  binaries: string[];
  args: string[];
  /** Markers used to locate the project root for this rule. */
  rootMarkers: string[];
  /** LSP languageId to report for a given file extension. */
  languageIdFor: (ext: string) => string;
  /**
   * How the server reports per-file diagnostics. `push` servers send
   * `textDocument/publishDiagnostics`; `pull` servers answer
   * `textDocument/diagnostic` on demand (LSP 3.17).
   */
  diagnosticsMode: "push" | "pull";
  /** Extra gate on a resolved binary (e.g. a version check). Cached per path. */
  accepts?: (binary: string) => boolean | Promise<boolean>;
  startupTimeoutMs: number;
  diagnosticsWaitMs: number;
  quietMs: number;
  maxFileSizeBytes: number;
  initializationOptions: unknown;
  settings: unknown;
  cwd?: string;
  env?: Record<string, string>;
}

const TS_LANGUAGE_IDS: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascriptreact",
  ".mjs": "javascript",
  ".cjs": "javascript",
};

const TS_EXTENSIONS = Object.keys(TS_LANGUAGE_IDS);

const RULE_DEFAULTS = {
  diagnosticsMode: "push" as const,
  startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
  diagnosticsWaitMs: DEFAULT_DIAGNOSTICS_WAIT_MS,
  quietMs: DEFAULT_QUIET_MS,
  maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE,
  initializationOptions: {},
  settings: {},
};

const tscLspSupport = new Map<string, Promise<boolean>>();

/**
 * `tsc --lsp` only exists in the native compiler (TypeScript 7+), and the flag
 * is undocumented in `--help`, so the only reliable test is the version.
 * The probe is cached per binary; callers race it against a short budget so a
 * hung compiler cannot stall the tool result.
 */
function supportsTscLsp(binary: string): Promise<boolean> {
  const cached = tscLspSupport.get(binary);
  if (cached) return cached;
  const probe = new Promise<boolean>((resolve) => {
    try {
      execFile(
        binary,
        ["--version"],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            resolve(false);
            return;
          }
          const major = /(\d+)\.\d+/.exec(stdout);
          resolve(major !== null && Number(major[1]) >= 7);
        },
      );
    } catch {
      resolve(false);
    }
  });
  tscLspSupport.set(binary, probe);
  return probe;
}

/**
 * Discovery is a single ordered list: the first eligible rule that claims the
 * file and has a resolvable binary wins. `requires` gates a rule on project
 * files, so `deno lsp` is only used in a Deno project while a plain TypeScript
 * project falls through to `typescript-language-server`.
 */
const BUILTIN_RULES: ServerRule[] = [
  {
    ...RULE_DEFAULTS,
    id: "deno",
    requires: ["deno.json", "deno.jsonc"],
    extensions: TS_EXTENSIONS,
    binaries: ["deno"],
    args: ["lsp"],
    rootMarkers: ["deno.json", "deno.jsonc"],
    languageIdFor: (ext) => TS_LANGUAGE_IDS[ext] ?? "typescript",
  },
  {
    ...RULE_DEFAULTS,
    id: "tsc",
    extensions: TS_EXTENSIONS,
    binaries: ["tsc", "tsgo"],
    args: ["--lsp", "--stdio"],
    // `tsc` resolves its own tsconfig and handles monorepos with one process,
    // so the lockfile is a better anchor than tsconfig.json.
    rootMarkers: [
      "package-lock.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lockb",
      "bun.lock",
      "tsconfig.json",
      "jsconfig.json",
      "package.json",
    ],
    languageIdFor: (ext) => TS_LANGUAGE_IDS[ext] ?? "typescript",
    // TypeScript 7 reports per-file diagnostics only via pull; its push channel
    // carries project/config-level diagnostics keyed to the tsconfig URI.
    diagnosticsMode: "pull",
    accepts: supportsTscLsp,
    // The native binary is ~24 MB and indexes the whole project on first touch.
    startupTimeoutMs: 20000,
  },
  {
    ...RULE_DEFAULTS,
    id: "typescript",
    extensions: TS_EXTENSIONS,
    binaries: ["typescript-language-server"],
    args: ["--stdio"],
    rootMarkers: ["tsconfig.json", "jsconfig.json", "package.json"],
    languageIdFor: (ext) => TS_LANGUAGE_IDS[ext] ?? "typescript",
  },
  {
    ...RULE_DEFAULTS,
    id: "basedpyright",
    extensions: [".py", ".pyi"],
    binaries: ["basedpyright-langserver", "pyright-langserver"],
    args: ["--stdio"],
    rootMarkers: ["pyproject.toml", "pyrightconfig.json", "setup.py"],
    languageIdFor: () => "python",
  },
  {
    ...RULE_DEFAULTS,
    id: "gopls",
    extensions: [".go"],
    binaries: ["gopls"],
    args: [],
    rootMarkers: ["go.mod", "go.work"],
    languageIdFor: () => "go",
  },
  {
    ...RULE_DEFAULTS,
    id: "rust",
    extensions: [".rs"],
    binaries: ["rust-analyzer"],
    args: [],
    rootMarkers: ["Cargo.toml"],
    languageIdFor: () => "rust",
  },
];

/** Marker used to locate a project-local `.pi/lsp.json`. */
const CONFIG_MARKER = join(".pi", "lsp.json");

// ---------------------------------------------------------------------------
// Config loading (`~/.pi/agent/lsp.json` and trusted `<root>/.pi/lsp.json`)
// ---------------------------------------------------------------------------

interface LspServerConfig {
  id: string;
  enabled?: boolean;
  include?: string[];
  filenames?: string[];
  requires?: string[];
  rootMarkers?: string[];
  maxFileSizeBytes?: number;
  bin?: string | string[];
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  languageIdByExtension?: Record<string, string>;
  diagnosticsMode?: "push" | "pull";
  startupTimeoutMs?: number;
  diagnosticsWaitMs?: number;
  quietMs?: number;
  initializationOptions?: unknown;
  settings?: unknown;
}

interface LspConfigFile {
  version?: number;
  servers?: LspServerConfig[];
}

/**
 * Shared with the `pi-lsp` package: `~/.pi/agent/lsp.json` is the user-level
 * server list. Project-local `<root>/.pi/lsp.json` is only read for trusted
 * projects.
 */
function globalConfigPath(): string {
  return join(homedir(), ".pi", "agent", "lsp.json");
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Clamp config timeouts so Node's 32-bit `setTimeout` limit cannot turn them into 1ms. */
function timeoutNumber(value: unknown): number | undefined {
  const number = positiveNumber(value);
  return number === undefined ? undefined : Math.min(number, MAX_TIMEOUT_MS);
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function sanitizeServer(server: LspServerConfig): LspServerConfig {
  const args = stringArray(server.args);
  const env = stringRecord(server.env);
  const bin = Array.isArray(server.bin)
    ? server.bin.filter((entry): entry is string => typeof entry === "string")
    : typeof server.bin === "string"
      ? server.bin
      : undefined;
  return {
    ...server,
    bin,
    args,
    env,
    include: stringArray(server.include),
    filenames: stringArray(server.filenames),
    requires: stringArray(server.requires),
    rootMarkers: stringArray(server.rootMarkers),
    languageIdByExtension: stringRecord(server.languageIdByExtension),
    cwd: typeof server.cwd === "string" ? server.cwd : undefined,
    diagnosticsMode:
      server.diagnosticsMode === "push" || server.diagnosticsMode === "pull"
        ? server.diagnosticsMode
        : undefined,
    maxFileSizeBytes: positiveNumber(server.maxFileSizeBytes),
    startupTimeoutMs: timeoutNumber(server.startupTimeoutMs),
    diagnosticsWaitMs: timeoutNumber(server.diagnosticsWaitMs),
    quietMs: timeoutNumber(server.quietMs),
  };
}

function normalizeServers(raw: unknown): LspServerConfig[] {
  if (!raw || typeof raw !== "object") return [];
  const servers = (raw as LspConfigFile).servers;
  if (!Array.isArray(servers)) return [];
  return servers
    .filter(
      (s): s is LspServerConfig =>
        !!s && typeof s === "object" && typeof (s as LspServerConfig).id === "string",
    )
    .map(sanitizeServer);
}

async function loadGlobalServers(): Promise<LspServerConfig[]> {
  return normalizeServers(await readJsonFile(globalConfigPath()));
}

async function loadProjectServers(projectRoot: string): Promise<LspServerConfig[]> {
  return normalizeServers(await readJsonFile(join(projectRoot, ".pi", "lsp.json")));
}

const configCache = new Map<string, { servers: LspServerConfig[]; expires: number }>();

async function cachedServers(
  key: string,
  load: () => Promise<LspServerConfig[]>,
): Promise<LspServerConfig[]> {
  const cached = configCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.servers;
  const servers = await load();
  configCache.set(key, { servers, expires: Date.now() + CONFIG_TTL_MS });
  return servers;
}

function getGlobalServers(): Promise<LspServerConfig[]> {
  return cachedServers("global", loadGlobalServers);
}

/**
 * Project-local config can change the command that gets executed, so it is only
 * read for trusted projects.
 */
function getProjectServers(projectRoot: string): Promise<LspServerConfig[]> {
  return cachedServers(`project:${projectRoot}`, () => loadProjectServers(projectRoot));
}

function extensionsFromInclude(include: string[] | undefined): string[] {
  if (!include) return [];
  const extensions = new Set<string>();
  for (const pattern of include) {
    const match = /\*\.([A-Za-z0-9]+)$/.exec(pattern);
    if (match) extensions.add(`.${match[1].toLowerCase()}`);
  }
  return [...extensions];
}

function normalizeExtension(ext: string): string {
  return ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
}

/** Turn a config entry into a rule, inheriting from the built-in it overrides. */
function ruleFromConfig(server: LspServerConfig, base: ServerRule | undefined): ServerRule {
  const languageIdByExtension = server.languageIdByExtension
    ? Object.fromEntries(
        Object.entries(server.languageIdByExtension).map(([ext, id]) => [
          normalizeExtension(ext),
          id,
        ]),
      )
    : undefined;

  const configured = languageIdByExtension ? Object.keys(languageIdByExtension) : [];
  const included = extensionsFromInclude(server.include);
  const extensions =
    configured.length > 0 ? configured : included.length > 0 ? included : base?.extensions ?? [];

  const fallbackLanguageId = base?.languageIdFor;
  const languageIdFor = languageIdByExtension
    ? (ext: string) => languageIdByExtension[ext] ?? fallbackLanguageId?.(ext) ?? "plaintext"
    : fallbackLanguageId ?? (() => "plaintext");

  const binaries = server.bin
    ? Array.isArray(server.bin)
      ? server.bin
      : [server.bin]
    : base?.binaries ?? [];

  return {
    id: server.id,
    extensions,
    filenames: server.filenames ?? base?.filenames,
    requires: server.requires ?? base?.requires,
    binaries,
    args: server.args ?? base?.args ?? [],
    rootMarkers: server.rootMarkers ?? base?.rootMarkers ?? [".git"],
    languageIdFor,
    diagnosticsMode: server.diagnosticsMode ?? base?.diagnosticsMode ?? "push",
    accepts: base?.accepts,
    startupTimeoutMs: server.startupTimeoutMs ?? base?.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
    diagnosticsWaitMs: server.diagnosticsWaitMs ?? base?.diagnosticsWaitMs ?? DEFAULT_DIAGNOSTICS_WAIT_MS,
    quietMs: server.quietMs ?? base?.quietMs ?? DEFAULT_QUIET_MS,
    maxFileSizeBytes: server.maxFileSizeBytes ?? base?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE,
    initializationOptions: server.initializationOptions ?? base?.initializationOptions ?? {},
    settings: server.settings ?? base?.settings ?? {},
    cwd: server.cwd ?? base?.cwd,
    env: server.env ?? base?.env,
  };
}

/** Built-in rules, overridden or extended by config entries sharing their id. */
function mergeRules(servers: LspServerConfig[]): ServerRule[] {
  const byId = new Map(BUILTIN_RULES.map((rule) => [rule.id, rule]));
  const order = BUILTIN_RULES.map((rule) => rule.id);

  for (const server of servers) {
    if (server.enabled === false) {
      byId.delete(server.id);
      continue;
    }
    if (!byId.has(server.id)) order.push(server.id);
    byId.set(server.id, ruleFromConfig(server, byId.get(server.id)));
  }

  return order
    .map((id) => byId.get(id))
    .filter((rule): rule is ServerRule => rule !== undefined);
}

interface PickedServer {
  rule: ServerRule;
  binary: string;
}

function ruleMatches(rule: ServerRule, ext: string, name: string): boolean {
  return rule.extensions.includes(ext) || (rule.filenames?.includes(name) ?? false);
}

function satisfiesRequires(rule: ServerRule, root: string): boolean {
  if (!rule.requires || rule.requires.length === 0) return true;
  return rule.requires.some((marker) => {
    try {
      accessSync(join(root, marker));
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Resolve `check` within `ms`, treating a slow check as "not accepted". The
 * underlying probe keeps running and warms its cache for the next call.
 */
async function acceptsWithin(
  check: (binary: string) => boolean | Promise<boolean>,
  binary: string,
  ms: number,
): Promise<boolean> {
  const result = check(binary);
  if (typeof result === "boolean") return result;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([result, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Pick the first eligible rule that claims the file and has a resolvable binary.
 * Declaration order is priority: built-ins first, then config entries.
 */
async function pickRule(
  filePath: string,
  rules: ServerRule[],
  root: string,
  trusted: boolean,
): Promise<PickedServer | undefined> {
  const ext = extname(filePath).toLowerCase();
  const name = basename(filePath);

  const candidates = rules.filter(
    (rule) => ruleMatches(rule, ext, name) && satisfiesRequires(rule, root),
  );

  for (const rule of candidates) {
    let binary: string | undefined;
    for (const candidate of rule.binaries) {
      binary = binaryForProject(candidate, root, trusted);
      if (binary) break;
    }
    if (!binary) continue;
    // The gate applies to the rule, not to the search: a project pinning an
    // older `tsc` must fall through to another server rather than silently
    // running a newer compiler from PATH against it.
    if (rule.accepts && !(await acceptsWithin(rule.accepts, binary, BLOCKING_BUDGET_MS))) continue;
    return { rule, binary };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Binary resolution
// ---------------------------------------------------------------------------

function executableNames(binary: string): string[] {
  if (process.platform !== "win32") return [binary];
  const pathext = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean);
  const names = new Set<string>([binary]);
  for (const ext of pathext) {
    names.add(binary + ext.toLowerCase());
    names.add(binary + ext.toUpperCase());
  }
  return [...names];
}

function isExecutable(path: string): boolean {
  try {
    // Directories pass X_OK on Unix; only regular files can be spawned.
    if (!statSync(path).isFile()) return false;
    accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableIn(dir: string, binary: string): string | undefined {
  for (const name of executableNames(binary)) {
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

function binaryInPath(binary: string): string | undefined {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const found = findExecutableIn(dir, binary);
    if (found) return found;
  }
  return undefined;
}

/**
 * Where user-level toolchains install binaries. Only consulted after `PATH`, so
 * an explicit `PATH` entry always wins. Covers launches with a minimal `PATH`
 * (GUI, systemd, non-login shells).
 */
function toolchainDirs(): string[] {
  const home = homedir();
  const dirs = [
    process.env.CONDA_PREFIX &&
      join(process.env.CONDA_PREFIX, process.platform === "win32" ? "Scripts" : "bin"),
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
    join(home, "go", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".deno", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".asdf", "shims"),
    join(home, ".volta", "bin"),
    join(home, ".nix-profile", "bin"),
    "/nix/var/nix/profiles/default/bin",
  ];
  return dirs.filter((dir): dir is string => !!dir);
}

const binaryCache = new Map<string, { path: string; expires: number }>();
/** How long a miss is remembered, so a burst of edits does not rescan PATH. */
const BINARY_MISS_TTL_MS = 5000;

/**
 * Return the executable path for `binary`. Project-local locations (virtual
 * environments and `node_modules/.bin`) are only considered when the project is
 * trusted, so a repository cannot execute a committed binary without consent.
 * Positive results are cached for a minute; misses for a few seconds, so a
 * newly installed server is picked up without restarting the session.
 */
function binaryForProject(binary: string, projectRoot: string, trusted: boolean): string | undefined {
  const key = `${binary}\0${projectRoot}\0${trusted ? "1" : "0"}`;
  const cached = binaryCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.path || undefined;
  const found = findBinaryForProject(binary, projectRoot, trusted);
  if (binaryCache.size > 1000) binaryCache.clear();
  binaryCache.set(key, {
    path: found ?? "",
    expires: Date.now() + (found ? BINARY_CACHE_TTL_MS : BINARY_MISS_TTL_MS),
  });
  return found;
}

function findBinaryForProject(
  binary: string,
  projectRoot: string,
  trusted: boolean,
): string | undefined {
  // A configured path is used as-is; joining it onto every search directory
  // would produce a path that never exists.
  if (isAbsolute(binary) || binary.includes("/") || binary.includes("\\")) {
    const candidate = isAbsolute(binary) ? binary : resolve(projectRoot, binary);
    return isExecutable(candidate) ? candidate : undefined;
  }
  // An activated virtual environment is user-controlled, not project-controlled.
  const virtualEnv = process.env.VIRTUAL_ENV;
  if (virtualEnv) {
    const found = findExecutableIn(
      process.platform === "win32" ? join(virtualEnv, "Scripts") : join(virtualEnv, "bin"),
      binary,
    );
    if (found) return found;
  }

  if (trusted) {
    const venvDirs =
      process.platform === "win32"
        ? [join(".venv", "Scripts"), join("venv", "Scripts")]
        : [join(".venv", "bin"), join("venv", "bin")];
    for (const venv of venvDirs) {
      const found = findExecutableIn(join(projectRoot, venv), binary);
      if (found) return found;
    }
    // Hoisted dependencies (monorepos) live in an ancestor `node_modules/.bin`.
    let dir = projectRoot;
    for (let depth = 0; depth < 5; depth++) {
      const found = findExecutableIn(join(dir, "node_modules", ".bin"), binary);
      if (found) return found;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const fromPath = binaryInPath(binary);
  if (fromPath) return fromPath;

  for (const dir of toolchainDirs()) {
    const found = findExecutableIn(dir, binary);
    if (found) return found;
  }
  return undefined;
}

const rootCache = new Map<string, string>();

function findProjectRoot(filePath: string, rootMarkers: string[], fallback: string): string {
  const start = dirname(filePath);
  const cacheKey = `${start}\0${fallback}\0${rootMarkers.join("\0")}`;
  const cached = rootCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let dir = start;
  let result = fallback;
  let found = false;
  for (;;) {
    for (const marker of rootMarkers) {
      try {
        accessSync(join(dir, marker));
        result = dir;
        found = true;
        break;
      } catch {
        // keep looking
      }
    }
    if (found) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (rootCache.size > 1000) rootCache.clear();
  rootCache.set(cacheKey, result);
  return result;
}

/** True when `child` is `parent` or lives underneath it. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** True when neither path is outside the other's tree. */
function sameLineage(a: string, b: string): boolean {
  return isWithin(a, b) || isWithin(b, a);
}

// ---------------------------------------------------------------------------
// Growable byte queue (avoids O(n^2) `Buffer.concat` on every chunk)
// ---------------------------------------------------------------------------

class BufferQueue {
  private chunks: Buffer[] = [];
  private head = 0;
  private size = 0;

  get length(): number {
    return this.size;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  /** Return a view of the first `n` bytes, concatenating only when needed. */
  peek(n: number): Buffer | undefined {
    if (this.size < n) return undefined;
    if (n === 0) return Buffer.alloc(0);
    const first = this.chunks[this.head];
    if (first.length >= n) return first.subarray(0, n);
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    for (let i = this.head; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      const take = Math.min(chunk.length, n - offset);
      chunk.copy(out, offset, 0, take);
      offset += take;
      if (offset === n) break;
    }
    return out;
  }

  consume(n: number): void {
    if (n <= 0) return;
    n = Math.min(n, this.size);
    this.size -= n;
    let remaining = n;
    while (remaining > 0 && this.head < this.chunks.length) {
      const first = this.chunks[this.head];
      if (first.length <= remaining) {
        remaining -= first.length;
        this.head++;
      } else {
        this.chunks[this.head] = first.subarray(remaining);
        remaining = 0;
      }
    }
    // Compact occasionally so the backing array does not grow without bound.
    if (this.head > 0 && (this.head >= 64 || this.head * 2 >= this.chunks.length)) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  clear(): void {
    this.chunks = [];
    this.head = 0;
    this.size = 0;
  }
}

// ---------------------------------------------------------------------------
// Minimal JSON-RPC / LSP stdio client
// ---------------------------------------------------------------------------

interface Position {
  line: number;
  character: number;
}

interface Range {
  start: Position;
  end?: Position;
}

interface LspDiagnostic {
  range: Range;
  severity?: number; // 1 = error, 2 = warning, 3 = info, 4 = hint
  message?: string;
  code?: string | number | { value?: string | number };
  source?: string;
}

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

interface LspClientOptions {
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

class LspClient {
  private readonly binary: string;
  private readonly proc: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly buffer = new BufferQueue();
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
    this.buffer.push(data);
    for (;;) {
      const searchLimit = Math.min(this.buffer.length, MAX_HEADER_BYTES);
      const head = this.buffer.peek(searchLimit);
      if (!head) return;
      const headerEnd = head.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (this.buffer.length > MAX_HEADER_BYTES) {
          this.fail("LSP protocol error: header too large");
        }
        return;
      }

      const header = head.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.fail("LSP protocol error: missing Content-Length");
        return;
      }

      const len = Number.parseInt(match[1], 10);
      if (!Number.isFinite(len) || len < 0 || len > MAX_MESSAGE_BYTES) {
        this.fail("LSP protocol error: invalid Content-Length");
        return;
      }

      const bodyStart = headerEnd + 4;
      const total = bodyStart + len;
      if (this.buffer.length < total) return;
      const frame = this.buffer.peek(total);
      if (!frame) return;
      const body = frame.subarray(bodyStart, total).toString("utf8");
      this.buffer.consume(total);

      let msg: unknown;
      try {
        msg = JSON.parse(body);
      } catch {
        // Ignore a malformed message and keep parsing the rest.
        continue;
      }
      try {
        this.onMessage(msg);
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
    this.rootUri = rootUri;
    this.rootPath = rootPath;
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
    this.waiters.clear();
    this.buffer.clear();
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

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function sanitize(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\r?\n/g, " ")
    .trim();
}

function severityLabel(severity: number | undefined): string {
  switch (severity) {
    case 1:
      return "error";
    case 2:
      return "warning";
    case 3:
      return "info";
    case 4:
      return "hint";
    default:
      return "error";
  }
}

function diagnosticCode(code: LspDiagnostic["code"]): string {
  if (code == null) return "";
  const value = typeof code === "object" ? code.value : code;
  return value == null ? "" : ` [${sanitize(String(value))}]`;
}

function formatDiagnostic(diagnostic: LspDiagnostic): string {
  const line = (diagnostic.range?.start?.line ?? 0) + 1; // LSP is 0-based
  const col = (diagnostic.range?.start?.character ?? 0) + 1;
  // Bound the input before running the sanitizing regexes.
  const rawMessage = (typeof diagnostic.message === "string" ? diagnostic.message : "").slice(
    0,
    MAX_DIAGNOSTIC_MESSAGE * 2,
  );
  const message = sanitize(rawMessage).slice(0, MAX_DIAGNOSTIC_MESSAGE);
  return `  ${line}:${col}  ${severityLabel(diagnostic.severity)}  ${message}${diagnosticCode(diagnostic.code)}`;
}

function isReportableDiagnostic(diagnostic: LspDiagnostic): boolean {
  return (
    !!diagnostic &&
    typeof diagnostic === "object" &&
    (diagnostic.severity === 1 || diagnostic.severity === 2 || diagnostic.severity === undefined)
  );
}

interface DiagnosticBlock {
  header: string;
  body: string;
  errors: number;
  warnings: number;
}

function formatDiagnosticBlock(
  binary: string,
  diagnostics: LspDiagnostic[],
  filePath?: string,
): DiagnosticBlock | undefined {
  if (!Array.isArray(diagnostics)) return undefined;
  const filtered = diagnostics.filter(isReportableDiagnostic);
  if (filtered.length === 0) return undefined;

  filtered.sort(
    (a, b) =>
      (a.range?.start?.line ?? 0) - (b.range?.start?.line ?? 0) ||
      (a.range?.start?.character ?? 0) - (b.range?.start?.character ?? 0),
  );

  const errors = filtered.filter(
    (diagnostic) => diagnostic.severity === 1 || diagnostic.severity === undefined,
  ).length;
  const warnings = filtered.filter((diagnostic) => diagnostic.severity === 2).length;

  const lines: string[] = [];
  const shown = filtered.slice(0, MAX_DIAGNOSTIC_LINES);
  for (const diagnostic of shown) lines.push(formatDiagnostic(diagnostic));
  const remaining = filtered.length - shown.length;
  if (remaining > 0) lines.push(`  ... and ${remaining} more`);

  return {
    // File path beside the binary name, mirroring the edit tool's header.
    header: filePath ? `${binary} ${filePath}` : `${binary} diagnostics:`,
    body: lines.join("\n"),
    errors,
    warnings,
  };
}

const DIAG_PREVIEW_LINES = 3;

/** Compact diagnostic row: one header line plus dim, gutter-prefixed output. */
class DiagBlock implements Component {
  constructor(
    private theme: Theme,
    private left: string,
    private right: string,
    private lines: string[],
    private indent: number,
    private expanded: boolean,
    private expandHint: string,
    private onToggle?: (expanded: boolean) => void,
  ) {}

  render(width: number): string[] {
    const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const available = Math.max(1, inner - this.indent);
    const right = this.fitRight(available);
    const out = [this.renderHeader(inner, right)];
    out.push(...this.renderOutput(inner, visibleWidth(right)));
    return out;
  }

  /** The status, truncated to half the row so it can never crowd out the label. */
  private fitRight(available: number): string {
    const maxRight = Math.max(1, Math.floor(available / 2));
    return visibleWidth(this.right) > maxRight
      ? truncateToWidth(this.right, maxRight, "…")
      : this.right;
  }

  private renderHeader(inner: number, right: string): string {
    const prefix = " ".repeat(this.indent);
    const available = Math.max(1, inner - this.indent);
    if (available < 8) return prefix + truncateToWidth(this.left, available, "…");
    const rightWidth = visibleWidth(right);
    const maxLeft = Math.max(1, available - rightWidth - ROW_GAP);
    const left = truncateToWidth(this.left, maxLeft, "…");
    const gap = Math.max(1, available - visibleWidth(left) - rightWidth);
    return prefix + left + " ".repeat(gap) + right;
  }

  private renderOutput(inner: number, reserve: number): string[] {
    if (this.lines.length === 0) return [];
    const gutterWidth = this.indent + 2;
    if (inner <= gutterWidth) {
      return this.lines.map((line) => truncateToWidth(line, inner, "…"));
    }
    const gutter = " ".repeat(this.indent) + this.theme.fg("borderMuted", "│ ");
    // Stop where the header's label stops, so the block reads as one column.
    const max = Math.max(1, inner - gutterWidth - ROW_GAP - reserve);
    const showAll = this.expanded || this.lines.length <= DIAG_PREVIEW_LINES + 1;
    const visible = showAll ? this.lines : this.lines.slice(0, DIAG_PREVIEW_LINES);
    const out: string[] = [];
    for (const line of visible) {
      // Expanded shows the whole message, so wrap instead of cutting it at the edge.
      if (this.expanded) {
        const bodyMax = Math.max(1, max - 2);
        wrapTextWithAnsi(line, bodyMax).forEach((segment, index) =>
          out.push(gutter + (index === 0 ? segment : `  ${segment}`)),
        );
      } else {
        out.push(gutter + truncateToWidth(line, max, "…"));
      }
    }
    if (!showAll) {
      const hidden = this.lines.length - DIAG_PREVIEW_LINES;
      const hint = this.theme.fg(
        "muted",
        `… +${hidden} ${hidden === 1 ? "line" : "lines"} (${this.expandHint})`,
      );
      out.push(gutter + truncateToWidth(hint, max, "…"));
    }
    return out;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.expanded = !this.expanded;
    this.onToggle?.(this.expanded);
    return { handled: true, render: true };
  }

  invalidate(): void {}
}

function shortPath(path: string): string {
  const clean = sanitize(path);
  if (!clean) return "";
  const home = homedir().replace(/[\\/]+$/, "");
  if (home) {
    if (clean === home) return "~";
    if (clean.startsWith(home + "/") || clean.startsWith(home + "\\")) {
      return "~" + clean.slice(home.length);
    }
  }
  return clean;
}

/** Wait up to `ms` for initialization, without cancelling the underlying work. */
function waitForInit(initPromise: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    initPromise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

interface FailureRecord {
  attempts: number;
  retryAt: number;
}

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
  const failures = new Map<string, FailureRecord>();
  const notified = new Map<string, number>();
  const lastUsed = new Map<string, number>();
  const silentTimeouts = new Map<string, number>();
  // Click-to-expand overrides, keyed by entry id, so the state survives the
  // component rebuilds pi performs on the global expand toggle or invalidate.
  const entryExpanded = new Map<string, boolean>();
  const fileQueues = new Map<string, Promise<unknown>>();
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

  function clientKey(rule: ServerRule, projectRoot: string): string {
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

  /** Serialize read + didChange + wait for a single file to avoid stale races. */
  function withFileQueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = fileQueues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    fileQueues.set(key, next);
    void next
      .finally(() => {
        if (fileQueues.get(key) === next) fileQueues.delete(key);
      })
      .catch(() => undefined);
    return next;
  }

  function scheduleFailure(key: string, permanent = false): void {
    if (shuttingDown) return;
    const previous = failures.get(key);
    const attempts = (previous?.attempts ?? 0) + 1;
    // A rejected `initialize` means the server is misconfigured, not flaky:
    // retrying every minute would only repeat the same failure.
    const delayMs = permanent
      ? PERMANENT_RETRY_MS
      : Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
    failures.set(key, { attempts, retryAt: Date.now() + delayMs });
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

    const failure = failures.get(key);
    if (failure && failure.retryAt > Date.now()) return undefined;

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

    return withFileQueue(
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
        if (!client.isClosed) failures.delete(clientKey(rule, projectRoot));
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
    });
  });

  pi.on("session_start", () => {
    shuttingDown = false;
    shutdownController = new AbortController();
    lastSweep = 0;
    failures.clear();
    notified.clear();
    silentTimeouts.clear();
    entryExpanded.clear();
    fileEdits.clear();
    rootCache.clear();
    binaryCache.clear();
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
    failures.clear();
    fileQueues.clear();
    fileEdits.clear();
    await Promise.allSettled(shutdowns);
    await Promise.allSettled([...background]);
  });
}
