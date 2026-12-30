/**
 * Language-server rules: the built-in ordered list, config-file shapes, and
 * the pure normalization/merge logic that turns user config into rules.
 */

import { execFile } from "node:child_process";
import {
  BINARY_CACHE_TTL_MS,
  DEFAULT_DIAGNOSTICS_WAIT_MS,
  DEFAULT_MAX_FILE_SIZE,
  DEFAULT_QUIET_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} from "./limits.ts";

export interface ServerRule {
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

interface TscLspCacheEntry {
  promise: Promise<boolean>;
  expires: number;
}

const tscLspSupport = new Map<string, TscLspCacheEntry>();

/**
 * Return the cached probe for `binary` if it is still fresh; drop and
 * return `undefined` once it has expired so a tsc upgrade mid-session
 * is re-probed. Mirrors the binary-cache TTL in `resolve.ts`.
 */
export function cachedTscLspSupport(binary: string, now = Date.now()): Promise<boolean> | undefined {
  const entry = tscLspSupport.get(binary);
  if (!entry) return undefined;
  if (entry.expires > now) return entry.promise;
  tscLspSupport.delete(binary);
  return undefined;
}

/**
 * `tsc --lsp` only exists in the native compiler (TypeScript 7+), and the flag
 * is undocumented in `--help`, so the only reliable test is the version.
 * The probe is cached per binary for `BINARY_CACHE_TTL_MS`; callers race it
 * against a short budget so a hung compiler cannot stall the tool result.
 */
export function supportsTscLsp(binary: string): Promise<boolean> {
  const cached = cachedTscLspSupport(binary);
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
  tscLspSupport.set(binary, { promise: probe, expires: Date.now() + BINARY_CACHE_TTL_MS });
  return probe;
}

/**
 * Discovery is a single ordered list: the first eligible rule that claims the
 * file and has a resolvable binary wins. `requires` gates a rule on project
 * files, so `deno lsp` is only used in a Deno project while a plain TypeScript
 * project falls through to `typescript-language-server`.
 */
export const BUILTIN_RULES: ServerRule[] = [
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
    rootMarkers: ["tsconfig.json", "jsconfig.json"],
    languageIdFor: (ext) => TS_LANGUAGE_IDS[ext] ?? "typescript",
    // typescript-language-server v6 routes initial hover/references requests to
    // a partialSemantic syntax server backed by an inferred single-file project,
    // which answers 'any' for cross-file types and misses cross-file references.
    initializationOptions: { tsserver: { useSyntaxServer: "never" } },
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

export interface LspServerConfig {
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

export interface LspConfigFile {
  version?: number;
  servers?: LspServerConfig[];
}

export function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Clamp config timeouts so Node's 32-bit `setTimeout` limit cannot turn them into 1ms. */
export function timeoutNumber(value: unknown): number | undefined {
  const number = positiveNumber(value);
  return number === undefined ? undefined : Math.min(number, MAX_TIMEOUT_MS);
}

export function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : undefined;
}

export function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function sanitizeServer(server: LspServerConfig): LspServerConfig {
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

export function normalizeServers(raw: unknown): LspServerConfig[] {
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

export function extensionsFromInclude(include: string[] | undefined): string[] {
  if (!include) return [];
  const extensions = new Set<string>();
  for (const pattern of include) {
    const match = /\*\.([A-Za-z0-9]+)$/.exec(pattern);
    if (match) extensions.add(`.${match[1].toLowerCase()}`);
  }
  return [...extensions];
}

export function normalizeExtension(ext: string): string {
  return ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
}

/** Turn a config entry into a rule, inheriting from the built-in it overrides. */
export function ruleFromConfig(server: LspServerConfig, base: ServerRule | undefined): ServerRule {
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
export function mergeRules(servers: LspServerConfig[]): ServerRule[] {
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

export function ruleMatches(rule: ServerRule, ext: string, name: string): boolean {
  return rule.extensions.includes(ext) || (rule.filenames?.includes(name) ?? false);
}