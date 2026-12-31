/**
 * Parsing of Telegram Bot API `getUpdates` payloads and command text.
 * Pure: no fetch, no I/O.
 */

export interface TelegramCommand {
  /** Command name without the leading `/` and without `@botname`, lower-case. */
  name: string;
  /** Arguments following the command, trimmed. */
  args: string;
}

export type ParsedUpdateKind = "text" | "photo" | "other";

export interface ParsedUpdate {
  updateId: number;
  /** Chat type; only `"private"` chats are accepted. */
  chatType: string;
  /** Chat the message came from. */
  chatId: number;
  /** Sender user id. */
  fromId: number;
  kind: ParsedUpdateKind;
  /** Message text (only for `text` updates). */
  text: string;
  /** Parsed command, when the text starts with `/`. */
  command: TelegramCommand | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Parse `/name args`, `/name@bot args`, and plain text (returns null). */
export function parseTelegramCommand(text: string): TelegramCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const [first, ...rest] = trimmed.split(/\s+/);
  const rawName = first.slice(1).split("@")[0];
  if (!rawName) return null;
  return { name: rawName.toLowerCase(), args: rest.join(" ").trim() };
}

export function isFromOwner(fromId: number, ownerId: number | null): boolean {
  return ownerId !== null && fromId === ownerId;
}

/**
 * Parse one raw `getUpdates` entry. Returns null for malformed entries or
 * updates without a `message` (edited messages, channel posts, etc.).
 */
export function parseTelegramUpdate(raw: unknown): ParsedUpdate | null {
  if (!isRecord(raw) || !isNumber(raw.update_id)) return null;
  const message = raw.message;
  if (!isRecord(message)) return null;
  const chat = message.chat;
  const from = message.from;
  // Private chats only: one bot <-> one owner <-> one common chat.
  // Groups, supergroups and channels are rejected, as are non-positive ids.
  if (!isRecord(chat) || chat.type !== "private" || !isPositiveInt(chat.id)) return null;
  if (!isRecord(from) || !isPositiveInt(from.id)) return null;

  const text = typeof message.text === "string" ? message.text : "";
  const kind: ParsedUpdateKind = Array.isArray(message.photo) && message.photo.length > 0
    ? "photo"
    : text.length > 0
      ? "text"
      : "other";
  return {
    updateId: raw.update_id,
    chatType: chat.type as string,
    chatId: chat.id,
    fromId: from.id,
    kind,
    text,
    command: kind === "text" ? parseTelegramCommand(text) : null,
  };
}

/** Parse a `getUpdates` response body into the valid updates, in order. */
export function parseTelegramUpdates(raw: unknown): ParsedUpdate[] {
  if (!isRecord(raw) || !Array.isArray(raw.result)) return [];
  const updates: ParsedUpdate[] = [];
  for (const entry of raw.result) {
    const parsed = parseTelegramUpdate(entry);
    if (parsed) updates.push(parsed);
  }
  return updates;
}
