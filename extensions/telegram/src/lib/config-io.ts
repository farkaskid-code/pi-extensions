/**
 * Telegram config file read/write. Default location:
 * `~/.pi/agent/telegram.json` (override: `PI_TELEGRAM_CONFIG`).
 * `PI_TELEGRAM_BOT_TOKEN` overrides the file's token in memory.
 *
 * The single-poller lock lives at `${configPath}.lock` (see
 * `resolveLockPath`) — a sibling file next to the resolved config path.
 */

import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseTelegramConfig, type TelegramConfig } from "./config.ts";
import {
  isProcessAlive,
  isStale,
  parsePollLock,
  type PollLock,
} from "./lock.ts";

function agentDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

/** Resolve the config file path (env override, else the agent-dir default). */
export function resolveConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PI_TELEGRAM_CONFIG?.trim();
  if (!override) return join(agentDir(env), "telegram.json");
  if (override === "~") return join(homedir(), "telegram.json");
  if (override.startsWith("~/") || override.startsWith("~\\")) {
    const remainder = override.slice(2);
    return remainder ? join(homedir(), remainder) : join(homedir(), "telegram.json");
  }
  return isAbsolute(override) ? override : resolve(process.cwd(), override);
}

/** The single-poller lock file: `${configPath}.lock` next to the config file. */
export function resolveLockPath(env: NodeJS.ProcessEnv = process.env): string {
  return `${resolveConfigPath(env)}.lock`;
}

/**
 * Load config from the file (missing/corrupt file → defaults), applying the
 * `PI_TELEGRAM_BOT_TOKEN` env override when present.
 */
export async function loadTelegramConfig(
  path?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<TelegramConfig> {
  const filePath = path ?? resolveConfigPath(env);
  let config: TelegramConfig;
  try {
    config = parseTelegramConfig(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    config = parseTelegramConfig(undefined);
  }
  const envToken = env.PI_TELEGRAM_BOT_TOKEN?.trim();
  if (envToken) config = { ...config, botToken: envToken };
  return config;
}

/** Write config via a temp file + rename so a crash never leaves a torn file. */
export async function saveTelegramConfig(
  config: TelegramConfig,
  path?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const filePath = path ?? resolveConfigPath(env);
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(tmp, filePath);
}

/** Debug logging for lock decisions, gated on `PI_TELEGRAM_DEBUG`. */
function debugLog(message: string): void {
  if (process.env.PI_TELEGRAM_DEBUG?.trim()) console.error(`[telegram-lock] ${message}`);
}

function lockJson(lock: PollLock): string {
  return JSON.stringify(lock, null, 2) + "\n";
}

async function writeLockAtomic(lockPath: string, lock: PollLock): Promise<void> {
  await mkdir(dirname(lockPath), { recursive: true });
  const tmp = `${lockPath}.tmp`;
  await writeFile(tmp, lockJson(lock), { encoding: "utf8", mode: 0o600 });
  await rename(tmp, lockPath);
}

/** Read the current lock file, or null when missing/corrupt. */
export async function readPollLock(path?: string): Promise<PollLock | null> {
  const lockPath = path ?? resolveLockPath();
  try {
    return parsePollLock(JSON.parse(await readFile(lockPath, "utf8")));
  } catch {
    return null;
  }
}

async function readLock(lockPath: string): Promise<PollLock | null> {
  try {
    return parsePollLock(JSON.parse(await readFile(lockPath, "utf8")));
  } catch {
    return null;
  }
}

function isOurLock(lock: PollLock, _sessionId: string): boolean {
  // PID alone identifies our lock: a session switch within one process
  // (new/resume/reload) must be able to refresh it even with a new
  // sessionId. (Release still checks sessionId, so a shutdown that
  // races a new session_start cannot delete the new session's lock.)
  return lock.pid === process.pid;
}

/**
 * Acquire the single-poller lock (first-wins). Returns true when this
 * process now holds it: freshly created, a stale holder's lock taken over,
 * or our own existing lock refreshed. Returns false when a live,
 * non-stale holder owns it.
 */
export async function acquirePollLock(path?: string, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const now = Date.now();
  const fresh: PollLock = { pid: process.pid, sessionId, startedAt: now, heartbeatAt: now };
  try {
    const handle = await open(lockPath, "wx");
    try {
      await handle.writeFile(lockJson(fresh), "utf8");
    } finally {
      await handle.close();
    }
    debugLog(`acquired fresh lock ${lockPath} (pid ${process.pid})`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      debugLog(`acquire failed (non-EEXIST: ${(error as NodeJS.ErrnoException).code ?? error})`);
      return false;
    }
  }
  // A lock already exists: take over only if stale, refresh only if ours.
  const existing = await readLock(lockPath);
  if (existing && isOurLock(existing, sessionId)) {
    try {
      await writeLockAtomic(lockPath, { ...existing, heartbeatAt: Date.now() });
      debugLog(`refreshed own lock ${lockPath} (pid ${process.pid})`);
      return true;
    } catch {
      return false;
    }
  }
  if (existing === null || isStale(existing, Date.now(), isProcessAlive(existing.pid))) {
    try {
      await writeLockAtomic(lockPath, { ...fresh, startedAt: Date.now(), heartbeatAt: Date.now() });
      debugLog(
        existing === null
          ? `took over missing/corrupt lock ${lockPath} (pid ${process.pid})`
          : `took over stale lock ${lockPath} (holder pid ${existing.pid}, alive ${isProcessAlive(existing.pid)}, heartbeat age ${Date.now() - existing.heartbeatAt}ms)`,
      );
      return true;
    } catch {
      return false;
    }
  }
  debugLog(
    `refused: held by pid ${existing!.pid} (session ${existing!.sessionId}, heartbeat age ${Date.now() - existing!.heartbeatAt}ms)`,
  );
  return false;
}

/** Refresh the heartbeat of our own lock; returns false when the lock is not ours. */
export async function refreshPollLock(path?: string, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const existing = await readLock(lockPath);
  if (!existing || !isOurLock(existing, sessionId)) {
    debugLog(`heartbeat refresh failed: ${existing ? `held by pid ${existing.pid}` : "no lock file"}`);
    return false;
  }
  try {
    await writeLockAtomic(lockPath, { ...existing, heartbeatAt: Date.now() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Release the lock only when it matches our pid and sessionId.
 * Also cleans up a leftover `${lockPath}.tmp` when releasing.
 */
export async function releasePollLock(path?: string, pid = process.pid, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const existing = await readLock(lockPath);
  if (!existing || existing.pid !== pid || existing.sessionId !== sessionId) return false;
  try {
    await unlink(lockPath);
  } catch {
    return false;
  }
  try {
    await unlink(`${lockPath}.tmp`);
  } catch {
    // A leftover temp file is harmless; release already happened.
  }
  return true;
}
