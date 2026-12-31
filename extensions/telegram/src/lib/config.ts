/**
 * Telegram configuration: shape, validation, and defaults.
 *
 * The bot token is a credential. It lives only in `~/.pi/agent/telegram.json`
 * (or the `PI_TELEGRAM_BOT_TOKEN` env var) and must never be printed or sent
 * into Telegram chats.
 */

/** Telegram Bot API message length limit. */
export const MAX_MESSAGE_CHARS = 4096;
/** Bot API file-download cap (20 MB). v1 does not download files. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** Pairing codes expire this long after generation. */
export const PAIRING_TTL_MS = 3 * 60 * 1000;

export interface TelegramConfig {
  /** Bot token. Empty string means unconfigured. */
  botToken: string;
  /** Paired Telegram user ID, or null when unconfigured. */
  ownerId: number | null;
  /** Whether polling is enabled. */
  enabled: boolean;
  /** Last processed update_id; polling resumes from `lastUpdateId + 1`. */
  lastUpdateId: number;
}

export const DEFAULT_CONFIG: TelegramConfig = {
  botToken: "",
  ownerId: null,
  enabled: true,
  lastUpdateId: 0,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Validate an unknown config value (e.g. parsed JSON) into a TelegramConfig.
 * Invalid fields fall back to defaults rather than throwing, so a bad file
 * fails closed instead of crashing the session.
 */
export function parseTelegramConfig(raw: unknown): TelegramConfig {
  if (!isRecord(raw)) return { ...DEFAULT_CONFIG };
  return {
    botToken: isNonEmptyString(raw.botToken) ? raw.botToken.trim() : "",
    ownerId: isPositiveInt(raw.ownerId) ? raw.ownerId : null,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled,
    lastUpdateId: isNonNegativeInt(raw.lastUpdateId) ? raw.lastUpdateId : 0,
  };
}

/** True when the token and owner are both configured. */
export function isFullyConfigured(config: TelegramConfig): boolean {
  return config.botToken.length > 0 && config.ownerId !== null;
}

/** True when polling may run: enabled and a token present (owner may be pending pairing). */
export function isPollingConfigured(config: TelegramConfig): boolean {
  return config.enabled && config.botToken.length > 0;
}
