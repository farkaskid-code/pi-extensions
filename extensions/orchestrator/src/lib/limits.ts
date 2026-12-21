/**
 * Shared defaults, bounds, and environment variable names for the
 * orchestrator extension.
 */

export const DEFAULT_MODEL = "inherit";
export const DEFAULT_THINKING = "inherit";
export const DEFAULT_MAX_DEPTH = 3;
export const DEFAULT_MAX_CONCURRENCY = 2;
export const DEFAULT_MAX_CHILDREN = 8;
export const DEFAULT_MAX_TOTAL_AGENTS = 16;
export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export const MIN_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_ALLOWED_DEPTH = 5;
export const MAX_ALLOWED_CONCURRENCY = 8;
export const MAX_ALLOWED_CHILDREN = 32;
export const MAX_ALLOWED_TOTAL_AGENTS = 64;

export const HEALTH_TIMEOUT_MS = 1_500;
export const KILL_GRACE_MS = 2_000;
export const CANCEL_GRACE_MS = 500;
export const CONFIG_TTL_MS = 5_000;

export const MAX_SUMMARY_CHARS = 8_000;
export const MAX_TOUCHED_FILES = 40;
export const MAX_STDERR_CHARS = 2_000;
export const MAX_QUESTION_CHARS = 8_000;
export const MAX_ANSWER_CHARS = 16_000;
export const MAX_IPC_LINE_CHARS = 1_000_000;
export const MAX_EVENT_LINE_CHARS = 10_000_000;
export const IPC_AUTH_TIMEOUT_MS = 5_000;
export const MAX_IPC_CONNECTIONS = 64;

export const ENV_DEPTH = "PI_ORCHESTRATOR_DEPTH";
export const ENV_MAX_DEPTH = "PI_ORCHESTRATOR_MAX_DEPTH";
export const ENV_SERIAL = "PI_ORCHESTRATOR_SERIAL";
export const ENV_CHILD_ID = "PI_ORCHESTRATOR_CHILD_ID";
export const ENV_TITLE = "PI_ORCHESTRATOR_TITLE";
export const ENV_IPC = "PI_ORCHESTRATOR_IPC";
export const ENV_TOKEN = "PI_ORCHESTRATOR_TOKEN";
export const ENV_ROLE = "PI_ORCHESTRATOR_ROLE";
export const ENV_BIN = "PI_ORCHESTRATOR_BIN";
export const ENV_MODEL = "PI_ORCHESTRATOR_MODEL";
export const ENV_THINKING = "PI_ORCHESTRATOR_THINKING";
export const ENV_MAX_CONCURRENCY = "PI_ORCHESTRATOR_MAX_CONCURRENCY";
export const ENV_MAX_CHILDREN = "PI_ORCHESTRATOR_MAX_CHILDREN";
export const ENV_TIMEOUT_MS = "PI_ORCHESTRATOR_TIMEOUT_MS";
export const ENV_HEALTH_URL = "PI_ORCHESTRATOR_HEALTH_URL";
export const ENV_DEBUG_DIR = "PI_ORCHESTRATOR_DEBUG_DIR";
export const ENV_MAX_TOTAL_AGENTS = "PI_ORCHESTRATOR_MAX_TOTAL_AGENTS";
export const ENV_BUDGET_ADDR = "PI_ORCHESTRATOR_BUDGET_ADDR";
export const ENV_BUDGET_TOKEN = "PI_ORCHESTRATOR_BUDGET_TOKEN";
