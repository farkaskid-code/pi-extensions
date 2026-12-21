/**
 * Pure configuration schema, validation, merging, and model/thinking/depth
 * resolution for the orchestrator extension.
 */

import { join } from "node:path";
import {
  DEFAULT_CHILD_CONTEXT_BUDGET,
  DEFAULT_CONTEXT_BUDGET_RESERVE,
  DEFAULT_CONTEXT_BUDGET_TOTAL,
  DEFAULT_MAX_CHILDREN,
  DEFAULT_MAX_TOTAL_AGENTS,
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  DEFAULT_SERVER_CONTEXT_SLOTS,
  DEFAULT_TIMEOUT_MS,
  ENV_CONTEXT_BUDGET_RESERVE,
  ENV_CONTEXT_BUDGET_TOTAL,
  ENV_DEFAULT_CHILD_CONTEXT_BUDGET,
  ENV_DEPTH,
  ENV_DEBUG_DIR,
  ENV_HEALTH_URL,
  ENV_MAX_CHILDREN,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_DEPTH,
  ENV_MAX_TOTAL_AGENTS,
  ENV_MODEL,
  ENV_SERIAL,
  ENV_SERVER_CONTEXT_SLOTS,
  ENV_THINKING,
  ENV_TIMEOUT_MS,
  MAX_ALLOWED_CHILDREN,
  MAX_ALLOWED_CONTEXT_TOKENS,
  MAX_ALLOWED_SERVER_SLOTS,
  MAX_ALLOWED_TOTAL_AGENTS,
  MAX_ALLOWED_CONCURRENCY,
  MAX_ALLOWED_DEPTH,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
} from "./limits.ts";

export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export type ThinkingSetting = "inherit" | ThinkingLevel;

export interface OrchestratorConfigPatch {
  model?: string;
  thinking?: ThinkingSetting;
  modelByDepth?: Record<string, string>;
  thinkingByDepth?: Record<string, ThinkingSetting>;
  maxDepth?: number;
  maxConcurrency?: number;
  maxChildren?: number;
  maxTotalAgents?: number;
  contextBudgetTotal?: number;
  contextBudgetReserve?: number;
  serverContextSlots?: number;
  defaultChildContextBudget?: number;
  timeoutMs?: number;
  serial?: boolean;
  healthUrl?: string | null;
  childExtensions?: string[];
  defaultEnabled?: boolean;
  debugDir?: string;
}

export interface OrchestratorConfig {
  /** `"provider/id"` or `"inherit"` (reuse the parent's active model). */
  model: string;
  /** Thinking level for subagents, or `"inherit"` to reuse the parent's level. */
  thinking: ThinkingSetting;
  /** Optional per-depth model overrides keyed by child depth ("1", "2", ...). */
  modelByDepth: Record<string, string>;
  /** Optional per-depth thinking overrides keyed by child depth. */
  thinkingByDepth: Record<string, ThinkingSetting>;
  maxDepth: number;
  maxConcurrency: number;
  maxChildren: number;
  maxTotalAgents: number;
  contextBudgetTotal: number;
  contextBudgetReserve: number;
  serverContextSlots: number;
  defaultChildContextBudget: number;
  timeoutMs: number;
  serial: boolean;
  healthUrl?: string;
  childExtensions: string[];
  defaultEnabled: boolean;
  debugDir?: string;
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  model: DEFAULT_MODEL,
  thinking: DEFAULT_THINKING,
  modelByDepth: {},
  thinkingByDepth: {},
  maxDepth: DEFAULT_MAX_DEPTH,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  maxChildren: DEFAULT_MAX_CHILDREN,
  maxTotalAgents: DEFAULT_MAX_TOTAL_AGENTS,
  contextBudgetTotal: DEFAULT_CONTEXT_BUDGET_TOTAL,
  contextBudgetReserve: DEFAULT_CONTEXT_BUDGET_RESERVE,
  serverContextSlots: DEFAULT_SERVER_CONTEXT_SLOTS,
  defaultChildContextBudget: DEFAULT_CHILD_CONTEXT_BUDGET,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  serial: false,
  childExtensions: [],
  defaultEnabled: false,
};

export function expandHomePath(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(home, value.slice(2));
  }
  return value;
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function isThinkingSetting(value: unknown): value is ThinkingSetting {
  return value === "inherit" || isThinkingLevel(value);
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function parseIntEnv(value: string | undefined, min: number, max: number): number | undefined {
  if (!value || !/^-?\d+$/.test(value.trim())) return undefined;
  return clampInt(Number(value.trim()), min, max);
}

function parseBoolEnv(value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "1" || normalized === "true" || normalized === "on") return true;
  if (normalized === "0" || normalized === "false" || normalized === "off") return false;
  return undefined;
}

function isValidHealthUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeDepthMap<T>(
  raw: unknown,
  normalizeValue: (value: unknown) => T | undefined,
): Record<string, T> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const depth = Number(key);
    if (depth < 1 || depth > MAX_ALLOWED_DEPTH) continue;
    const normalized = normalizeValue(value);
    if (normalized !== undefined) out[String(depth)] = normalized;
  }
  return out;
}

/** Parse and validate an untrusted JSON object into a typed config patch. */
export function normalizeConfigPatch(raw: unknown): OrchestratorConfigPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: OrchestratorConfigPatch = {};

  if (typeof obj.model === "string" && obj.model.trim()) {
    patch.model = obj.model.trim();
  }
  if (isThinkingSetting(obj.thinking)) {
    patch.thinking = obj.thinking;
  }

  const modelByDepth = normalizeDepthMap(obj.modelByDepth, (value) =>
    typeof value === "string" && value.trim() ? value.trim() : undefined,
  );
  if (Object.keys(modelByDepth).length > 0) patch.modelByDepth = modelByDepth;

  const thinkingByDepth = normalizeDepthMap(obj.thinkingByDepth, (value) =>
    isThinkingSetting(value) ? value : undefined,
  );
  if (Object.keys(thinkingByDepth).length > 0) patch.thinkingByDepth = thinkingByDepth;

  const maxDepth = clampInt(obj.maxDepth, 0, MAX_ALLOWED_DEPTH);
  if (maxDepth !== undefined) patch.maxDepth = maxDepth;

  const maxConcurrency = clampInt(obj.maxConcurrency, 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  const maxChildren = clampInt(obj.maxChildren, 1, MAX_ALLOWED_CHILDREN);
  if (maxChildren !== undefined) patch.maxChildren = maxChildren;

  const maxTotalAgents = clampInt(obj.maxTotalAgents, 1, MAX_ALLOWED_TOTAL_AGENTS);
  if (maxTotalAgents !== undefined) patch.maxTotalAgents = maxTotalAgents;

  const contextBudgetTotal = clampInt(obj.contextBudgetTotal, 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (contextBudgetTotal !== undefined) patch.contextBudgetTotal = contextBudgetTotal;

  const contextBudgetReserve = clampInt(obj.contextBudgetReserve, 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (contextBudgetReserve !== undefined) patch.contextBudgetReserve = contextBudgetReserve;

  const serverContextSlots = clampInt(obj.serverContextSlots, 1, MAX_ALLOWED_SERVER_SLOTS);
  if (serverContextSlots !== undefined) patch.serverContextSlots = serverContextSlots;

  const defaultChildContextBudget = clampInt(obj.defaultChildContextBudget, 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (defaultChildContextBudget !== undefined) patch.defaultChildContextBudget = defaultChildContextBudget;

  const timeoutMs = clampInt(obj.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutMs !== undefined) patch.timeoutMs = timeoutMs;

  if (typeof obj.serial === "boolean") patch.serial = obj.serial;
  if (typeof obj.defaultEnabled === "boolean") patch.defaultEnabled = obj.defaultEnabled;

  if (obj.healthUrl === null || obj.healthUrl === "") {
    patch.healthUrl = null;
  } else if (typeof obj.healthUrl === "string" && isValidHealthUrl(obj.healthUrl.trim())) {
    patch.healthUrl = obj.healthUrl.trim();
  }

  if (Array.isArray(obj.childExtensions)) {
    const extensions = obj.childExtensions
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (extensions.length > 0) patch.childExtensions = extensions;
  }

  if (typeof obj.debugDir === "string" && obj.debugDir.trim()) {
    patch.debugDir = obj.debugDir.trim();
  }

  return patch;
}

/** Parse environment overrides (`PI_ORCHESTRATOR_*`). */
export function envConfigPatch(env: Record<string, string | undefined>): OrchestratorConfigPatch {
  const patch: OrchestratorConfigPatch = {};

  const model = env[ENV_MODEL]?.trim();
  if (model) patch.model = model;

  const thinking = env[ENV_THINKING]?.trim();
  if (isThinkingSetting(thinking)) patch.thinking = thinking;

  const maxDepth = parseIntEnv(env[ENV_MAX_DEPTH], 0, MAX_ALLOWED_DEPTH);
  if (maxDepth !== undefined) patch.maxDepth = maxDepth;

  const maxConcurrency = parseIntEnv(env[ENV_MAX_CONCURRENCY], 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  const maxChildren = parseIntEnv(env[ENV_MAX_CHILDREN], 1, MAX_ALLOWED_CHILDREN);
  if (maxChildren !== undefined) patch.maxChildren = maxChildren;

  const maxTotalAgents = parseIntEnv(env[ENV_MAX_TOTAL_AGENTS], 1, MAX_ALLOWED_TOTAL_AGENTS);
  if (maxTotalAgents !== undefined) patch.maxTotalAgents = maxTotalAgents;

  const contextBudgetTotal = parseIntEnv(env[ENV_CONTEXT_BUDGET_TOTAL], 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (contextBudgetTotal !== undefined) patch.contextBudgetTotal = contextBudgetTotal;

  const contextBudgetReserve = parseIntEnv(env[ENV_CONTEXT_BUDGET_RESERVE], 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (contextBudgetReserve !== undefined) patch.contextBudgetReserve = contextBudgetReserve;

  const serverContextSlots = parseIntEnv(env[ENV_SERVER_CONTEXT_SLOTS], 1, MAX_ALLOWED_SERVER_SLOTS);
  if (serverContextSlots !== undefined) patch.serverContextSlots = serverContextSlots;

  const defaultChildContextBudget = parseIntEnv(env[ENV_DEFAULT_CHILD_CONTEXT_BUDGET], 0, MAX_ALLOWED_CONTEXT_TOKENS);
  if (defaultChildContextBudget !== undefined) patch.defaultChildContextBudget = defaultChildContextBudget;

  const timeoutMs = parseIntEnv(env[ENV_TIMEOUT_MS], MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutMs !== undefined) patch.timeoutMs = timeoutMs;

  const serial = parseBoolEnv(env[ENV_SERIAL]);
  if (serial !== undefined) patch.serial = serial;

  const healthUrl = env[ENV_HEALTH_URL]?.trim();
  if (healthUrl) {
    if (isValidHealthUrl(healthUrl)) patch.healthUrl = healthUrl;
  }

  const debugDir = env[ENV_DEBUG_DIR]?.trim();
  if (debugDir) patch.debugDir = debugDir;

  return patch;
}

/** Merge defaults <- global <- project <- env patches. */
export function mergeOrchestratorConfig(
  ...patches: Array<OrchestratorConfigPatch | undefined>
): OrchestratorConfig {
  const out: OrchestratorConfig = {
    ...DEFAULT_CONFIG,
    modelByDepth: {},
    thinkingByDepth: {},
    childExtensions: [],
  };

  for (const patch of patches) {
    if (!patch) continue;
    if (patch.model !== undefined) {
      // Changing the worker model in a higher layer invalidates an inherited
      // healthUrl from a lower layer unless the same patch sets one explicitly.
      if (patch.model !== out.model && patch.healthUrl === undefined) {
        delete out.healthUrl;
      }
      out.model = patch.model;
    }
    if (patch.thinking !== undefined) out.thinking = patch.thinking;
    if (patch.modelByDepth !== undefined) {
      out.modelByDepth = { ...out.modelByDepth, ...patch.modelByDepth };
    }
    if (patch.thinkingByDepth !== undefined) {
      out.thinkingByDepth = { ...out.thinkingByDepth, ...patch.thinkingByDepth };
    }
    if (patch.maxDepth !== undefined) out.maxDepth = patch.maxDepth;
    if (patch.maxConcurrency !== undefined) out.maxConcurrency = patch.maxConcurrency;
    if (patch.maxChildren !== undefined) out.maxChildren = patch.maxChildren;
    if (patch.maxTotalAgents !== undefined) out.maxTotalAgents = patch.maxTotalAgents;
    if (patch.contextBudgetTotal !== undefined) out.contextBudgetTotal = patch.contextBudgetTotal;
    if (patch.contextBudgetReserve !== undefined) out.contextBudgetReserve = patch.contextBudgetReserve;
    if (patch.serverContextSlots !== undefined) out.serverContextSlots = patch.serverContextSlots;
    if (patch.defaultChildContextBudget !== undefined) out.defaultChildContextBudget = patch.defaultChildContextBudget;
    if (patch.timeoutMs !== undefined) out.timeoutMs = patch.timeoutMs;
    if (patch.serial !== undefined) out.serial = patch.serial;
    if (patch.healthUrl === null) {
      delete out.healthUrl;
    } else if (patch.healthUrl !== undefined) {
      out.healthUrl = patch.healthUrl;
    }
    if (patch.childExtensions !== undefined) {
      out.childExtensions = [...patch.childExtensions];
    }
    if (patch.defaultEnabled !== undefined) out.defaultEnabled = patch.defaultEnabled;
    if (patch.debugDir !== undefined) out.debugDir = patch.debugDir;
  }

  // Serial mode is single-flight: one active child per agent.
  if (out.serial) out.maxConcurrency = 1;

  return out;
}

/** Effective concurrency limit, capped by server context slots when context budgeting is enabled. */
export function effectiveMaxConcurrency(config: OrchestratorConfig): number {
  if (config.contextBudgetTotal > 0) {
    return Math.min(config.maxConcurrency, config.serverContextSlots);
  }
  return config.maxConcurrency;
}

/** Context tokens available to children after reserving the orchestrator's share. */
export function childContextPool(config: OrchestratorConfig): number {
  if (config.contextBudgetTotal <= 0) return 0;
  return Math.max(0, config.contextBudgetTotal - config.contextBudgetReserve);
}

/** Current nesting depth (`0` for the top-level interactive/headless Pi). */
export function parseDepth(env: Record<string, string | undefined>): number {
  const raw = env[ENV_DEPTH]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 0;
  return Number(raw);
}

/** Whether serial mode was inherited from the parent process. */
export function parseSerialEnv(env: Record<string, string | undefined>): boolean {
  return parseBoolEnv(env[ENV_SERIAL]) === true;
}

/**
 * Resolve the concrete `--model` spec passed to a child `pi` CLI.
 * `"inherit"` resolves to the parent's active model (`provider/id`), or
 * `undefined` if no active model is available.
 */
export function resolveModel(
  configured: string,
  activeModel?: { provider?: string; id?: string },
): string | undefined {
  const trimmed = configured.trim();
  if (!trimmed || trimmed.toLowerCase() === "inherit") {
    if (activeModel?.provider && activeModel?.id) {
      return `${activeModel.provider}/${activeModel.id}`;
    }
    return activeModel?.id || undefined;
  }
  return trimmed;
}

/** Resolve the model for a child at `depth`, honoring explicit override and per-depth config. */
export function resolveModelForDepth(
  config: OrchestratorConfig,
  depth: number,
  override: string | undefined,
  activeModel?: { provider?: string; id?: string },
): string | undefined {
  const configured =
    (override?.trim() || undefined) ??
    config.modelByDepth[String(depth)] ??
    config.model;
  return resolveModel(configured, activeModel);
}

/** Resolve the absolute max depth cap for a spawned child. */
export function resolveChildMaxDepth(opts: {
  childDepth: number;
  configMaxDepth: number;
  maxDepth?: number;
  allowSubagents?: boolean;
  depthBudget?: number;
}): number {
  if (opts.allowSubagents === false) return opts.childDepth;
  let requested = opts.configMaxDepth;
  if (opts.depthBudget !== undefined && Number.isFinite(opts.depthBudget)) {
    requested = Math.min(
      requested,
      opts.childDepth + Math.max(0, Math.trunc(opts.depthBudget)),
    );
  }
  if (opts.maxDepth !== undefined && Number.isFinite(opts.maxDepth)) {
    requested = Math.min(requested, Math.max(0, Math.trunc(opts.maxDepth)));
  }
  return Math.min(opts.configMaxDepth, requested);
}

/** Resolve the thinking level for a child at `depth`. */
export function resolveThinkingForDepth(
  config: OrchestratorConfig,
  depth: number,
  override: ThinkingLevel | undefined,
  parentThinking: ThinkingLevel | undefined,
): ThinkingLevel | undefined {
  if (override) return override;
  const setting = config.thinkingByDepth[String(depth)] ?? config.thinking;
  if (setting === "inherit") return parentThinking;
  return setting;
}
