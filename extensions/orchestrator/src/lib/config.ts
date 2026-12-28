/**
 * Pure configuration schema, validation, merging, and model/thinking
 * resolution for the orchestrator extension.
 */

import { join } from "node:path";
import {
  DEFAULT_MAX_CHILDREN,
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  DEFAULT_TIMEOUT_MS,
  ENV_DEBUG_DIR,
  ENV_MAX_CHILDREN,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_RUNS,
  ENV_MODEL,
  ENV_SERIAL,
  ENV_THINKING,
  ENV_TIMEOUT_MS,
  MAX_ALLOWED_CHILDREN,
  MAX_ALLOWED_CONCURRENCY,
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
  maxConcurrency?: number;
  maxChildren?: number;
  timeoutMs?: number;
  serial?: boolean;
  defaultEnabled?: boolean;
  debugDir?: string;
}

export interface OrchestratorConfig {
  /** `"provider/id"` or `"inherit"` (reuse the parent's active model). */
  model: string;
  /** Thinking level for runs, or `"inherit"` to reuse the parent's level. */
  thinking: ThinkingSetting;
  maxConcurrency: number;
  maxChildren: number;
  timeoutMs: number;
  serial: boolean;
  defaultEnabled: boolean;
  debugDir?: string;
}

/** Session-scoped child defaults set via `/orchestrator children`. `profile` is
 * `undefined` to use the model's default profile, a name for an explicit
 * profile, or `null` for explicitly no profile. */
export interface SessionChildDefaults {
  model: string;
  profile?: string | null;
}

export function isModelSpec(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.indexOf("/") > 0 && value.indexOf("/") < value.trim().length - 1;
}

export function normalizeChildDefaults(raw: unknown): SessionChildDefaults | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!isModelSpec(obj.model)) return undefined;
  const model = (obj.model as string).trim();
  if (obj.profile === null) return { model, profile: null };
  if (typeof obj.profile === "string" && obj.profile.trim()) {
    return { model, profile: obj.profile.trim() };
  }
  if (obj.profile !== undefined) return undefined;
  return { model };
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  model: DEFAULT_MODEL,
  thinking: DEFAULT_THINKING,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  maxChildren: DEFAULT_MAX_CHILDREN,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  serial: false,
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

  const maxConcurrency = clampInt(obj.maxConcurrency, 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  // `maxRuns` is the current name; `maxChildren` is kept as a legacy alias.
  const maxChildren = clampInt(obj.maxRuns ?? obj.maxChildren, 1, MAX_ALLOWED_CHILDREN);
  if (maxChildren !== undefined) patch.maxChildren = maxChildren;

  const timeoutMs = clampInt(obj.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutMs !== undefined) patch.timeoutMs = timeoutMs;

  if (typeof obj.serial === "boolean") patch.serial = obj.serial;
  if (typeof obj.defaultEnabled === "boolean") patch.defaultEnabled = obj.defaultEnabled;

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

  const maxConcurrency = parseIntEnv(env[ENV_MAX_CONCURRENCY], 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  const maxChildren = parseIntEnv(
    env[ENV_MAX_RUNS] ?? env[ENV_MAX_CHILDREN],
    1,
    MAX_ALLOWED_CHILDREN,
  );
  if (maxChildren !== undefined) patch.maxChildren = maxChildren;

  const timeoutMs = parseIntEnv(env[ENV_TIMEOUT_MS], MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutMs !== undefined) patch.timeoutMs = timeoutMs;

  const serial = parseBoolEnv(env[ENV_SERIAL]);
  if (serial !== undefined) patch.serial = serial;

  const debugDir = env[ENV_DEBUG_DIR]?.trim();
  if (debugDir) patch.debugDir = debugDir;

  return patch;
}

/** Merge defaults <- global <- project <- env patches. */
export function mergeOrchestratorConfig(
  ...patches: Array<OrchestratorConfigPatch | undefined>
): OrchestratorConfig {
  const out: OrchestratorConfig = { ...DEFAULT_CONFIG };

  for (const patch of patches) {
    if (!patch) continue;
    if (patch.model !== undefined) out.model = patch.model;
    if (patch.thinking !== undefined) out.thinking = patch.thinking;
    if (patch.maxConcurrency !== undefined) out.maxConcurrency = patch.maxConcurrency;
    if (patch.maxChildren !== undefined) out.maxChildren = patch.maxChildren;
    if (patch.timeoutMs !== undefined) out.timeoutMs = patch.timeoutMs;
    if (patch.serial !== undefined) out.serial = patch.serial;
    if (patch.defaultEnabled !== undefined) out.defaultEnabled = patch.defaultEnabled;
    if (patch.debugDir !== undefined) out.debugDir = patch.debugDir;
  }

  // Serial mode is single-flight: one active run at a time.
  if (out.serial) out.maxConcurrency = 1;

  return out;
}

/** Whether serial mode was inherited from the parent process. */
export function parseSerialEnv(env: Record<string, string | undefined>): boolean {
  return parseBoolEnv(env[ENV_SERIAL]) === true;
}

/**
 * Resolve the concrete `--model` spec passed to a run `pi` CLI.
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

/** Resolve the model for a run: per-delegate override, then session child
 * defaults, then configured model. */
export function resolveChildModel(
  config: OrchestratorConfig,
  sessionDefaults: SessionChildDefaults | undefined,
  override: string | undefined,
  activeModel?: { provider?: string; id?: string },
): string | undefined {
  const configured = override?.trim() || sessionDefaults?.model?.trim() || config.model;
  return resolveModel(configured, activeModel);
}

/** Resolve the model for a run, honoring an explicit per-delegate override. */
export function resolveModelForChild(
  config: OrchestratorConfig,
  override: string | undefined,
  activeModel?: { provider?: string; id?: string },
): string | undefined {
  const configured = (override?.trim() || undefined) ?? config.model;
  return resolveModel(configured, activeModel);
}

/** The active model's context window when the resolved model is the inherited one; undefined for explicit overrides. */
export function contextWindowForChild(
  resolvedModel: string | undefined,
  activeModel?: { provider?: string; id?: string; contextWindow?: number },
): number | undefined {
  const window = activeModel?.contextWindow;
  if (!resolvedModel || !activeModel || typeof window !== "number" || !Number.isFinite(window) || window <= 0) {
    return undefined;
  }
  const matches =
    (activeModel.provider && activeModel.id && resolvedModel === `${activeModel.provider}/${activeModel.id}`) ||
    (activeModel.id && resolvedModel === activeModel.id);
  return matches ? window : undefined;
}

/** Resolve the thinking level for a run: per-delegate override, then the
 * session child profile's thinking level, then configured thinking. */
export function resolveChildThinking(
  config: OrchestratorConfig,
  override: ThinkingLevel | undefined,
  profileThinking: ThinkingLevel | undefined,
  parentThinking: ThinkingLevel | undefined,
): ThinkingLevel | undefined {
  if (override) return override;
  if (profileThinking) return profileThinking;
  if (config.thinking === "inherit") return parentThinking;
  return config.thinking;
}

/** Resolve the thinking level for a run, honoring an explicit override. */
export function resolveThinkingForChild(
  config: OrchestratorConfig,
  override: ThinkingLevel | undefined,
  parentThinking: ThinkingLevel | undefined,
): ThinkingLevel | undefined {
  if (override) return override;
  if (config.thinking === "inherit") return parentThinking;
  return config.thinking;
}
