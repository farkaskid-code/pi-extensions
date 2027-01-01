# Changelog

## 0.1.5

- Manual activation: `session_start` no longer acquires the poll lock or
  starts polling. `/telegram activate` (alias: `enable`) explicitly makes
  the current session the active Telegram session, stealing a live
  holder's lock via `acquirePollLockForce`; `/telegram deactivate` (alias:
  `disable`) stops polling and releases the lock. The previous holder
  stops on its next heartbeat.

## 0.1.4

- Review fixes: stale-lock takeover now uses exclusive creation so only one
  contender wins, `isProcessAlive` treats `EPERM` as alive, lock acquisition
  creates a missing parent directory, and `update_id` must be a positive integer.
  Config/lock temp files use unique names and a leftover `0644` config temp is
  removed before writing `0600`.

## 0.1.3

- Single-poller lock (first-wins): one `${configPath}.lock` file with heartbeat;
  a second session does not poll, and `persist()` only runs for the poller.
- Private chats only: group/supergroup/channel updates and non-positive ids are rejected.
- `lastUpdateId` is persisted after each handled update, not only after a batch.
- The env token (`PI_TELEGRAM_BOT_TOKEN`) is never written to disk, and the config
  temp file is written with mode `0600`. `sendTelegram` uses a 10s timeout and
  checks `res.ok`.
- Pairing is limited to 5 invalid 6-digit attempts per challenge, and `/telegram pair`
  requires configured polling. The queued-prompt drain peeks before sending, so a
  failed send keeps the prompt queued. `chunkText` no longer splits surrogate pairs.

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
