# pi-telegram

Drive the live Pi session from Telegram. Long polling runs inside the Pi
process, so the bot shares the current session, model, and cwd. Activation
is manual: run `/telegram activate` to make a session the active Telegram
session (it steals the poll lock from any previous holder); polling stops
on `/telegram deactivate` or when Pi closes.

## Setup

1. Create a bot with `@BotFather` and put its token in
   `~/.pi/agent/telegram.json` (override path with `PI_TELEGRAM_CONFIG`,
   or set `PI_TELEGRAM_BOT_TOKEN` instead):

   ```json
   { "botToken": "...", "enabled": true, "lastUpdateId": 0 }
   ```

2. Run `pi -e ./extensions/telegram` and `/telegram pair` to get a
   3-minute pairing code; send that code to the bot in Telegram. That
   sets `ownerId`. Only the owner can use the bot.

3. Run `/telegram activate` to make this session the active Telegram
   session. Send text messages to the bot; replies are accumulated and
   flushed on `agent_end`, chunked at 4096 chars. `/stop` aborts the
   current run. Local commands: `/telegram status|pair|activate|deactivate`
   (`enable`/`disable` are aliases).

v1 is text only; photos are reported as "not supported yet". The token is
never printed or sent into chats. Zero LLM tools.
