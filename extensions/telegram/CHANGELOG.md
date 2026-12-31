# Changelog

## 0.1.2

- `/status` now shows context usage (`ctx.getContextUsage()`: tokens / window, percent) and compaction history (count, last reason, tokens before, age; failures shown as failed/aborted).

## 0.1.1

- Pairing no longer overwrites an existing `ownerId`; pairing is refused
  once an owner is configured.
- `PI_TELEGRAM_CONFIG="~"` now resolves to `~/telegram.json` instead of
  the home directory, and `parseTelegramConfig` trims the bot token.
- `session_start` resets `lastChatId` so replies do not go to a stale chat;
  polling now aborts its in-flight `getUpdates` request on shutdown/restart.
- Docs corrected: v1 stubs photos (no vision-model download) and replies
  are flushed on `agent_end`, not streamed.

## 0.1.0 - 2026-12-31

Initial release (MVP).

- Long-polling Telegram bridge inside the Pi session: owner-only text prompts
  injected via `sendUserMessage`, queued while busy and drained on `agent_end`;
  assistant replies accumulated from `text_delta` and flushed chunked at 4096
  chars on `agent_end`.
- Polling stops on `session_shutdown` and resumes from the persisted
  `lastUpdateId`. Fails closed without a bot token; without an owner only
  pairing codes are accepted.
- Pairing via `/telegram pair` (3-minute code); `/telegram status|enable|disable`.
- Telegram commands: `/start`, `/ping`, `/status`, `/stop` (via `ctx.abort()`),
  `/help`. Photos are stubbed as "not supported yet" (text only in v1).
- Config: `~/.pi/agent/telegram.json` (override `PI_TELEGRAM_CONFIG`), token
  also via `PI_TELEGRAM_BOT_TOKEN`. The token is never printed or sent into chats.
