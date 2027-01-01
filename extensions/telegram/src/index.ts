/**
 * pi-telegram — drive the live Pi session from Telegram (long polling, owner-only).
 *
 * In-process only: polling starts only on explicit `/telegram activate`
 * (manual activation) and stops on `/telegram deactivate` or
 * `session_shutdown`. Incoming owner text becomes prompts via
 * `pi.sendUserMessage` (queued while busy, drained on `agent_end`);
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
import {
  acquirePollLockForce,
  loadTelegramConfig,
  refreshPollLock,
  releasePollLock,
  resolveLockPath,
  saveTelegramConfig,
} from "./lib/config-io.ts";
import {
  canAcceptPairing,
  createPairingChallenge,
  isPairingValid,
  PAIRING_MAX_ATTEMPTS,
  type PairingChallenge,
} from "./lib/pairing.ts";
import { LOCK_HEARTBEAT_MS } from "./lib/lock.ts";
import {
  appendReplyDelta,
  enqueuePrompt,
  flushReply,
  peekNextPrompt,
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
  let isPoller = false;
  let lockPath: string | null = null;
  let currentSessionId = "";
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let pairingAttempts = 0;

  async function persist(): Promise<void> {
    if (!config || !isPoller) return;
    try {
      // Never write the env token to disk: persist a blank-token copy
      // when the in-memory token came from PI_TELEGRAM_BOT_TOKEN.
      const envToken = process.env.PI_TELEGRAM_BOT_TOKEN?.trim();
      const toSave = envToken && config.botToken === envToken ? { ...config, botToken: "" } : config;
      await saveTelegramConfig(toSave);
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
      const res = await fetch(`${base}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`sendMessage ${res.status}`);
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

  function clearHeartbeat(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startHeartbeat(): void {
    clearHeartbeat();
    heartbeatTimer = setInterval(() => {
      void refreshPollLock(lockPath ?? undefined, currentSessionId).then((ok) => {
        // Lock lost (taken over after going stale): stop polling so
        // exactly one process polls at a time.
        if (!ok) {
          isPoller = false;
          currentCtx?.ui.notify("telegram: polling taken over by another session", "info");
          stopPolling();
        }
      });
    }, LOCK_HEARTBEAT_MS);
  }

  function sessionIdOf(ctx: ExtensionContext | undefined): string {
    try {
      return ctx?.sessionManager.getSessionId?.() ?? "";
    } catch {
      return "";
    }
  }

  async function releasePollerLock(): Promise<void> {
    clearHeartbeat();
    if (isPoller && lockPath) {
      await releasePollLock(lockPath, process.pid, currentSessionId);
    }
    isPoller = false;
    lockPath = null;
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
          if (!polling || run !== pollRun) break;
          if (update.updateId > config.lastUpdateId) config.lastUpdateId = update.updateId;
          try {
            await handleUpdate(update);
          } catch {
            // One bad update must not stall polling.
          }
          // Persist after EACH handled update so a crash loses nothing.
          await persist();
        }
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
      pairingAttempts = 0;
      config = { ...(config ?? { botToken: "", ownerId: null, enabled: true, lastUpdateId: update.updateId }), ownerId: update.fromId };
      lastChatId = update.chatId;
      await persist();
      await sendTelegram(update.chatId, "Paired. Send me a message to start.");
      return;
    }
    // Brute-force guard: count invalid 6-digit attempts against a live
    // challenge; at the limit the challenge is cleared and /telegram pair
    // must be run again.
    if (
      update.kind === "text" &&
      pairing !== null &&
      Date.now() < pairing.expiresAt &&
      /^\d{6}$/.test(update.text.trim())
    ) {
      pairingAttempts++;
      if (pairingAttempts >= PAIRING_MAX_ATTEMPTS) {
        pairing = null;
        pairingAttempts = 0;
      }
    }
    if (!isFromOwner(update.fromId, config?.ownerId ?? null)) {
      // Without an owner, drop non-pairing spam silently; only refuse
      // when an owner is configured.
      if (config?.ownerId !== null) {
        await sendTelegram(update.chatId, "Sorry, this bot is paired to another user.");
      }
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
    pairingAttempts = 0;
    compaction = { count: countCompactions(ctx) };
    config = await loadTelegramConfig();
    // Release any lock held by the previous session in this process before
    // resetting state, so a new session starts inactive (manual activation).
    await releasePollerLock();
    stopPolling();
    isPoller = false;
    lockPath = null;
    clearHeartbeat();
    currentSessionId = sessionIdOf(ctx);
    if (config.botToken) {
      ctx.ui.notify(
        "telegram: configured — run /telegram activate to make this session the active Telegram session",
        "info",
      );
    } else if (config.enabled) {
      ctx.ui.notify(
        "telegram: not configured — set botToken (and pair an ownerId via /telegram pair)",
        "info",
      );
    }
  });

  pi.on("session_shutdown", async () => {
    stopPolling();
    await releasePollerLock();
    pairing = null;
    pairingAttempts = 0;
    queue = [];
    replyBuffer = "";
    currentCtx = null;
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
      // Peek first: only dequeue on success, so a throw keeps the prompt queued.
      const next = peekNextPrompt(queue);
      if (next !== null) {
        try {
          pi.sendUserMessage(next);
          takeNextPrompt(queue);
        } catch {
          // Keep the prompt queued for the next agent_end.
        }
      }
    }
  });

  pi.registerCommand("telegram", {
    description: "Telegram bridge: status | pair | activate | deactivate (enable/disable are aliases)",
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
          if (!config || !config.botToken || !isPoller) {
            ctx.ui.notify(
              "telegram: not active — run /telegram activate first (set botToken if unconfigured)",
              "info",
            );
            return;
          }
          if (!canAcceptPairing(config.ownerId)) {
            ctx.ui.notify("telegram: already paired — pairing is disabled once an owner is configured", "info");
            return;
          }
          pairing = createPairingChallenge(Date.now());
          pairingAttempts = 0;
          ctx.ui.notify(
            `telegram: pairing code ${pairing.code} (expires in 3 minutes). Send this exact code to the bot in Telegram.`,
            "info",
          );
          break;
        }
        case "activate":
        case "enable": {
          if (!config) {
            ctx.ui.notify("telegram: no config loaded — nothing to activate", "info");
            return;
          }
          if (!config.botToken) {
            ctx.ui.notify("telegram: polling is not configured — set botToken first", "info");
            return;
          }
          const sessionId = sessionIdOf(ctx);
          const path = lockPath ?? resolveLockPath();
          if (!(await acquirePollLockForce(path, sessionId))) {
            ctx.ui.notify("telegram: activation failed — another session just activated", "info");
            return;
          }
          isPoller = true;
          lockPath = path;
          currentSessionId = sessionId;
          startHeartbeat();
          config = { ...config, enabled: true };
          await persist();
          startPolling();
          ctx.ui.notify("telegram: activated — this session is now the active Telegram session", "info");
          break;
        }
        case "deactivate":
        case "disable": {
          if (!config) {
            ctx.ui.notify("telegram: no config loaded — nothing to deactivate", "info");
            return;
          }
          if (!isPoller) {
            ctx.ui.notify("telegram: not active — nothing to deactivate", "info");
            return;
          }
          config = { ...config, enabled: false };
          await persist();
          stopPolling();
          await releasePollerLock();
          ctx.ui.notify("telegram: deactivated", "info");
          break;
        }
        default:
          ctx.ui.notify("telegram: usage: status | pair | activate | deactivate", "info");
      }
    },
  });
}
