/**
 * Shared defaults and bounds for the delegate extension.
 */

export const DEFAULT_THINKING = "high" as const;
export const DEFAULT_MAX_DEPTH = 1;
export const DEFAULT_MAX_CONCURRENCY = 1;
export const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export const MIN_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_ALLOWED_DEPTH = 5;
export const MAX_ALLOWED_CONCURRENCY = 8;

export const HEALTH_TIMEOUT_MS = 1_500;
export const KILL_GRACE_MS = 2_000;
export const CONFIG_TTL_MS = 5_000;

export const MAX_SUMMARY_CHARS = 8_000;
export const MAX_TOUCHED_FILES = 40;
export const MAX_STDERR_CHARS = 2_000;

export const ENV_DEPTH = "PI_DELEGATE_DEPTH";
export const ENV_MAX_DEPTH = "PI_DELEGATE_MAX_DEPTH";
export const ENV_MODEL = "PI_DELEGATE_MODEL";
export const ENV_MAX_CONCURRENCY = "PI_DELEGATE_MAX_CONCURRENCY";
