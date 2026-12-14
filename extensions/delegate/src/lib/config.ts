/**
 * Pure configuration schema, validation, merging, and depth/model resolution
 * for the delegate extension.
 */

import {
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_MAX_DEPTH,
  DEFAULT_THINKING,
  DEFAULT_TIMEOUT_MS,
  ENV_DEPTH,
  ENV_MAX_CONCURRENCY,
  ENV_MAX_DEPTH,
  ENV_MODEL,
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

export interface DelegateConfigPatch {
  model?: string;
  thinking?: ThinkingLevel;
  maxDepth?: number;
  maxConcurrency?: number;
  timeoutMs?: number;
  healthUrl?: string | null;
}

export interface DelegateConfig {
  /** `"provider/id"` or `"inherit"` (reuse orchestrator's active model). */
  model: string;
  thinking: ThinkingLevel;
  maxDepth: number;
  maxConcurrency: number;
  timeoutMs: number;
  healthUrl?: string;
}

export const DEFAULT_CONFIG: DelegateConfig = {
  model: "inherit",
  thinking: DEFAULT_THINKING,
  maxDepth: DEFAULT_MAX_DEPTH,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  timeoutMs: DEFAULT_TIMEOUT_MS,
};

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function parseIntEnv(value: string | undefined, min: number, max: number): number | undefined {
  if (!value || !/^-?\d+$/.test(value.trim())) return undefined;
  return clampInt(Number(value.trim()), min, max);
}

function isValidHealthUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Parse and validate an untrusted JSON object into a typed config patch. */
export function normalizeConfigPatch(raw: unknown): DelegateConfigPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: DelegateConfigPatch = {};

  if (typeof obj.model === "string" && obj.model.trim()) {
    patch.model = obj.model.trim();
  }
  if (isThinkingLevel(obj.thinking)) {
    patch.thinking = obj.thinking;
  }
  const maxDepth = clampInt(obj.maxDepth, 0, MAX_ALLOWED_DEPTH);
  if (maxDepth !== undefined) patch.maxDepth = maxDepth;

  const maxConcurrency = clampInt(obj.maxConcurrency, 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  const timeoutMs = clampInt(obj.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutMs !== undefined) patch.timeoutMs = timeoutMs;

  if (obj.healthUrl === null || obj.healthUrl === "") {
    patch.healthUrl = null;
  } else if (typeof obj.healthUrl === "string" && isValidHealthUrl(obj.healthUrl.trim())) {
    patch.healthUrl = obj.healthUrl.trim();
  }

  return patch;
}

/** Parse environment overrides (`PI_DELEGATE_*`). */
export function envConfigPatch(env: Record<string, string | undefined>): DelegateConfigPatch {
  const patch: DelegateConfigPatch = {};
  const model = env[ENV_MODEL]?.trim();
  if (model) patch.model = model;

  const maxDepth = parseIntEnv(env[ENV_MAX_DEPTH], 0, MAX_ALLOWED_DEPTH);
  if (maxDepth !== undefined) patch.maxDepth = maxDepth;

  const maxConcurrency = parseIntEnv(env[ENV_MAX_CONCURRENCY], 1, MAX_ALLOWED_CONCURRENCY);
  if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;

  return patch;
}

/** Merge defaults <- global <- project <- env patches. */
export function mergeDelegateConfig(...patches: Array<DelegateConfigPatch | undefined>): DelegateConfig {
  const out: DelegateConfig = { ...DEFAULT_CONFIG };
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
    if (patch.maxDepth !== undefined) out.maxDepth = patch.maxDepth;
    if (patch.maxConcurrency !== undefined) out.maxConcurrency = patch.maxConcurrency;
    if (patch.timeoutMs !== undefined) out.timeoutMs = patch.timeoutMs;
    if (patch.healthUrl === null) {
      delete out.healthUrl;
    } else if (patch.healthUrl !== undefined) {
      out.healthUrl = patch.healthUrl;
    }
  }
  return out;
}

/** Current delegation nesting depth (`0` for top-level interactive/headless Pi). */
export function parseDepth(env: Record<string, string | undefined>): number {
  const raw = env[ENV_DEPTH]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 0;
  return Number(raw);
}

/**
 * Determine whether delegation should be disabled at factory load time based on
 * inherited depth environment variables (`PI_DELEGATE_DEPTH`, `PI_DELEGATE_MAX_DEPTH`).
 */
export function isDelegationBlockedByEnv(env: Record<string, string | undefined>): boolean {
  const depth = parseDepth(env);
  const inheritedMax = parseIntEnv(env[ENV_MAX_DEPTH], 0, MAX_ALLOWED_DEPTH);
  const effectiveMax = inheritedMax ?? DEFAULT_MAX_DEPTH;
  return depth >= effectiveMax;
}

/**
 * Resolve the concrete `--model` spec passed to the worker `pi` CLI.
 * `"inherit"` resolves to the orchestrator's active model (`provider/id`), or
 * `undefined` if no active model is available (letting child `pi` use its default).
 */
export function resolveWorkerModel(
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
