# Proposal: `pi-telegram` (own Telegram bridge)

Status: implemented — superseded by `README.md` and `CHANGELOG.md` 0.1.4. This document is retained as historical proposal context only.

## Goal

Let the user drive the **same live Pi session** from Telegram on their phone,
without a separate daemon, cloud relay, or public server. Telegram messages
become prompts in the running Pi session; assistant replies are accumulated
and flushed on `agent_end` as chunked Telegram messages. When Pi closes, the
bot goes silent.

## Non-goals (v1)

- No standalone/always-on service (that is a separate `pi --mode rpc` bridge).
- No group chats, no multi-user access, no webhook (long polling only).
- No voice transcription, no file uploads from Pi, no terminal-dialog mirroring.
- No automatic mirroring of terminal output or private reasoning.

## Architecture

```
Telegram (phone) ──HTTPS long-poll──► Pi extension ──► running Pi session
  getUpdates / sendMessage              (owner-only, queued prompts)
```

- The extension runs **inside** the Pi process, so it shares the current
  session, model, tools, and cwd. Incoming text is injected with
  `ctx.sendUserMessage(...)`; busy prompts queue and drain on `agent_end`.
- `message_update` `text_delta` events are accumulated per run and flushed
  on `agent_end`, split at Telegram's 4096-char limit.
- `ctx.abort()` backs `/stop`; `ctx.isIdle()` gates queue draining.
- Polling stops on `session_shutdown`; restart resumes from the persisted
  `update_id` offset so messages are not re-delivered.

## Security

- Bot token is a credential: stored only in `~/.pi/agent/telegram.json`
  (or `PI_TELEGRAM_BOT_TOKEN` env), never printed or sent into chats.
- Owner-only: only the paired Telegram user ID may use the bot; strangers
  get a generic refusal. Pairing requires a short-lived code generated
  locally (`/telegram pair`, 3-minute expiry).
- Telegram bot chats are not end-to-end encrypted. The agent retains normal
  shell/file access, so only use trusted projects.
- File downloads are capped (20 MB Bot API limit). Photos are stubbed in
  v1 — not downloaded or passed to vision models; media handling is a later
  phase.

## Config

`~/.pi/agent/telegram.json` (override: `PI_TELEGRAM_CONFIG`):

```json
{
  "botToken": "...",
  "ownerId": 123456789,
  "enabled": true,
  "lastUpdateId": 0
}
```

Local commands: `/telegram status`, `/telegram pair`, `/telegram disable`,
`/telegram enable`. Telegram commands: `/start`, `/ping`, `/status`,
`/stop`, `/help`.

## Phases

1. **MVP (implemented in v1):** config + pairing, long polling, owner-only text
   prompts, queueing, reply flushing on `agent_end`, `/ping` `/status` `/stop`.
2. **Media:** photo/document download → image prompt; reply-with-file tool.
3. **UX:** live draft editing, Stop button, model/thinking controls,
   terminal-dialog mirroring.

## Verification

Pure logic (chunking, update parsing, pairing, queue, config) is unit-tested
under `tests/telegram-*.test.ts`. Polling/extension wiring is manual-smoke
only: `pi -e ./extensions/telegram` with a real bot.
