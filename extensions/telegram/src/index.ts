/**
 * pi-telegram — drive the live Pi session from Telegram (long polling, owner-only).
 *
 * In-process only: polling starts on `session_start` and stops on
 * `session_shutdown`. Incoming owner text becomes prompts via
 * `ctx.sendUserMessage` (queued while busy, drained on `agent_end`);
 * assistant `text_delta`s accumulate and are flushed, chunked at 4096
 * chars, on `agent_end`. `/stop` aborts the current run.
 *
 * The bot token is a credential: stored only in `~/.pi/agent/telegram.json`
 * (or `PI_TELEGRAM_BOT_TOKEN`) and never printed or sent into chats.
 * Registers zero LLM tools. Module layout: this file is wiring only;
 * pure logic lives in `src/lib/`.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { chunkText } from "./lib/chunk.ts";
import { isFromOwner, parseTelegramUpdates, type ParsedUpdate } from "./lib/updates.ts";
import { isPollingConfigured, MAX_MESSAGE_CHARS, type TelegramConfig } from "./lib/config.ts";
import { loadTelegramConfig, saveTelegramConfig } from "./lib/config-io.ts";
import { canAcceptPairing, createPairingChallenge, isPairingValid, type PairingChallenge } from "./lib/pairing.ts";
import {
  appendReplyDelta,
  enqueuePrompt,
  flushReply,
  takeNextPrompt,
  type PromptQueue,
} from "./lib/queue.ts";
import { countCompactions, formatStatus, type CompactionState } from "./lib/status.ts";

const POLL_TIMEOUT_S = 30;
const MAX_BACKOFF_MS = 5_000;

export default function (pi: ExtensionAPI) {
  let config: TelegramConfig | null = null;
  let currentCtx: ExtensionContext | null = null;
  let lastChatId: number | null = null;
  let pairing: PairingChallenge | null = null;
  let queue: PromptQueue = [];
  let replyBuffer = "";
  let compaction: CompactionState = { count: 0 };
  let pollAbort: AbortController | null = null;
  let polling = false;
  let pollRun = 0;

  async function persist(): Promise<void> {
    if (!config) return;
    try {
      await saveTelegramConfig(config);
    } catch {
      // Persisting lastUpdateId is best-effort; polling continues regardless.
    }
  }

  function apiBase(): string | null {
    return config?.botToken ? `https://api.telegram.org/bot${config.botToken}` : null;
  }

  async function sendTelegram(chatId: number, text: string): Promise<void> {
    const base = apiBase();
    if (!base) return;
    try {
      await fetch(`${base}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
    } catch {
      // Telegram delivery is best-effort; the session keeps running.
    }
  }

  function stopPolling(): void {
    polling = false;
    pollRun++;
    pollAbort?.abort();
    pollAbort = null;
  }

  function startPolling(): void {
    if (polling || !config || !isPollingConfigured(config)) return;
    polling = true;
    void pollLoop(++pollRun);
  }

  async function pollLoop(run: number): Promise<void> {
    let backoffMs = 1_000;
    while (polling && config && run === pollRun) {
      const base = apiBase();
      if (!base) break;
      // One controller for the in-flight request: the timeout timer and
      // stopPolling() both abort it, so shutdown actually cancels the fetch.
      const requestAbort = new AbortController();
      pollAbort = requestAbort;
      const timer = setTimeout(() => requestAbort.abort(), (POLL_TIMEOUT_S + 5) * 1000);
      try {
        const res = await fetch(
          `${base}/getUpdates?offset=${config.lastUpdateId + 1}&timeout=${POLL_TIMEOUT_S}`,
          { signal: requestAbort.signal },
        );
        clearTimeout(timer);
        if (!res.ok) throw new Error(`getUpdates ${res.status}`);
        const updates = parseTelegramUpdates(await res.json());
        backoffMs = 1_000;
        for (const update of updates) {
          if (update.updateId > config.lastUpdateId) config.lastUpdateId = update.updateId;
          try {
            await handleUpdate(update);
          } catch {
            // One bad update must not stall polling.
          }
        }
        if (updates.length > 0) await persist();
      } catch {
        clearTimeout(timer);
        if (!polling || run !== pollRun) break;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }
  }

  async function handleUpdate(update: ParsedUpdate): Promise<void> {
    // Pairing code (any sender): only a live challenge matching the code sets ownerId,
    // and only while no owner is configured (re-pairing must not take over).
    if (
      update.kind === "text" &&
      canAcceptPairing(config?.ownerId ?? null) &&
      isPairingValid(pairing, update.text.trim(), Date.now())
    ) {
      pairing = null;
      config = { ...(config ?? { botToken: "", ownerId: null, enabled: true, lastUpdateId: update.updateId }), ownerId: update.fromId };
      lastChatId = update.chatId;
      await persist();
      await sendTelegram(update.chatId, "Paired. Send me a message to start.");
      return;
    }
    if (!isFromOwner(update.fromId, config?.ownerId ?? null)) {
      await sendTelegram(update.chatId, "Sorry, this bot is paired to another user.");
      return;
    }
    lastChatId = update.chatId;
    const ctx = currentCtx;
    if (update.kind === "photo") {
      await sendTelegram(update.chatId, "Photos are not supported yet in v1.");
      return;
    }
    if (update.kind !== "text") {
      await sendTelegram(update.chatId, "Only text messages are supported in v1.");
      return;
    }
    const command = update.command;
    if (command) {
      await handleCommand(command.name, command.args, update.chatId, ctx);
      return;
    }
    if (ctx?.isIdle()) {
      pi.sendUserMessage(update.text);
    } else {
      enqueuePrompt(queue, update.text);
    }
  }

  async function handleCommand(name: string, args: string, chatId: number, ctx: ExtensionContext | null): Promise<void> {
    switch (name) {
      case "start":
        await sendTelegram(chatId, "Connected to the live Pi session. Send a message, or /help.");
        break;
      case "ping":
        await sendTelegram(chatId, "pong");
        break;
      case "status": {
        const model = ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown";
        await sendTelegram(
          chatId,
          formatStatus({
            idle: ctx?.isIdle() ?? true,
            queued: queue.length,
            model,
            enabled: config?.enabled ?? false,
            usage: ctx?.getContextUsage(),
            compaction,
            now: Date.now(),
          }),
        );
        break;
      }
      case "stop":
        if (ctx && !ctx.isIdle()) {
          ctx.abort();
          await sendTelegram(chatId, "Stopping the current run…");
        } else {
          await sendTelegram(chatId, "Already idle.");
        }
        break;
      case "help":
        await sendTelegram(
          chatId,
          "/start — connect\n/ping — pong\n/status — session status\n/stop — abort the current run\n/help — this list",
        );
        break;
      default:
        await sendTelegram(chatId, `Unknown command /${name}. Try /help.`);
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    currentCtx = ctx;
    queue = [];
    replyBuffer = "";
    lastChatId = null;
    pairing = null;
    compaction = { count: countCompactions(ctx) };
    config = await loadTelegramConfig();
    stopPolling();
    if (isPollingConfigured(config)) {
      startPolling();
      ctx.ui.notify("telegram: polling started", "info");
    } else if (config.enabled) {
      ctx.ui.notify(
        "telegram: not configured — set botToken (and pair an ownerId via /telegram pair)",
        "info",
      );
    }
  });

  pi.on("session_shutdown", () => {
    stopPolling();
  });

  pi.on("session_compact", (event) => {
    compaction = {
      count: compaction.count + 1,
      last: {
        reason: event.reason,
        tokensBefore: event.compactionEntry.tokensBefore,
        at: Date.now(),
        failed: false,
      },
    };
  });

  pi.on("session_compact_failed", (event) => {
    compaction = {
      count: compaction.count,
      last: {
        reason: event.reason,
        at: Date.now(),
        failed: true,
        errorMessage: event.aborted ? "aborted" : event.errorMessage,
      },
    };
  });

  pi.on("message_update", (event) => {
    if (event.message.role !== "assistant") return;
    if (event.assistantMessageEvent.type === "text_delta") {
      replyBuffer = appendReplyDelta(replyBuffer, event.assistantMessageEvent.delta);
    }
  });

  pi.on("agent_end", async (_event, ctx) => {
    currentCtx = ctx;
    const flushed = flushReply(replyBuffer);
    replyBuffer = flushed.buffer;
    if (flushed.text && lastChatId !== null) {
      for (const chunk of chunkText(flushed.text, MAX_MESSAGE_CHARS)) {
        await sendTelegram(lastChatId, chunk);
      }
    }
    if (ctx.isIdle()) {
      const next = takeNextPrompt(queue);
      if (next !== null) pi.sendUserMessage(next);
    }
  });

  pi.registerCommand("telegram", {
    description: "Telegram bridge: status | pair | enable | disable",
    handler: async (args, ctx) => {
      const [verb] = args.trim().split(/\s+/);
      switch (verb) {
        case "status": {
          ctx.ui.notify(
            `telegram: enabled ${config?.enabled ?? false} | token configured ${Boolean(config?.botToken)} | owner configured ${config?.ownerId !== null} | lastUpdateId ${config?.lastUpdateId ?? 0} | queued ${queue.length}`,
            "info",
          );
          break;
        }
        case "pair": {
          if (!config?.botToken) {
            ctx.ui.notify("telegram: set botToken first (config file or PI_TELEGRAM_BOT_TOKEN)", "info");
            return;
          }
          if (!canAcceptPairing(config.ownerId)) {
            ctx.ui.notify("telegram: already paired — pairing is disabled once an owner is configured", "info");
            return;
          }
          pairing = createPairingChallenge(Date.now());
          ctx.ui.notify(
            `telegram: pairing code ${pairing.code} (expires in 3 minutes). Send this exact code to the bot in Telegram.`,
            "info",
          );
          break;
        }
        case "enable": {
          if (!config) return;
          config = { ...config, enabled: true };
          await persist();
          startPolling();
          ctx.ui.notify("telegram: enabled", "info");
          break;
        }
        case "disable": {
          if (!config) return;
          config = { ...config, enabled: false };
          await persist();
          stopPolling();
          ctx.ui.notify("telegram: disabled", "info");
          break;
        }
        default:
          ctx.ui.notify("telegram: usage: status | pair | enable | disable", "info");
      }
    },
  });
}
