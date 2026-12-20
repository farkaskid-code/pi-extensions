/**
 * Shared limits and timeouts. Node clamps `setTimeout` above 2^31-1 to 1ms, so
 * config-supplied values must be clamped to `MAX_TIMEOUT_MS` before use.
 */

export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const MAX_HEADER_BYTES = 8 * 1024;
export const MAX_STDERR_BYTES = 4 * 1024;
export const MAX_DIAGNOSTIC_LINES = 15;
export const MAX_DIAGNOSTIC_MESSAGE = 500;
export const MAX_OPEN_DOCUMENTS = 100;
export const DEFAULT_MAX_FILE_SIZE = 2 * 1024 * 1024;
export const DEFAULT_STARTUP_TIMEOUT_MS = 10000;
export const DEFAULT_DIAGNOSTICS_WAIT_MS = 3000;
export const DEFAULT_QUIET_MS = 200;
export const REQUEST_TIMEOUT_MS = 15000;
export const BLOCKING_BUDGET_MS = 400;
/** Inline wait budget for diagnostics once the server is already initialized. */
export const INLINE_DIAG_BUDGET_MS = 1500;
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 60000;
export const SHUTDOWN_GRACE_MS = 2000;
export const CONFIG_TTL_MS = 5000;
export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const IDLE_SWEEP_INTERVAL_MS = 60 * 1000;
export const NOTIFY_COOLDOWN_MS = 60 * 1000;
export const PERMANENT_RETRY_MS = 30 * 60 * 1000;
/** Node clamps `setTimeout` above this to 1ms, so config values must not exceed it. */
export const MAX_TIMEOUT_MS = 5 * 60 * 1000;
export const BINARY_CACHE_TTL_MS = 60 * 1000;
/** How long a miss is remembered, so a burst of edits does not rescan PATH. */
export const BINARY_MISS_TTL_MS = 5000;

/** Navigation queries are single-shot and fast; keep them well under the diagnostics timeout. */
export const NAV_REQUEST_TIMEOUT_MS = 10_000;
export const MAX_OUTLINE_SYMBOLS = 100;
export const MAX_NAV_LOCATIONS = 40;
export const MAX_HOVER_CHARS = 1_500;