/**
 * Telegram config file read/write. Default location:
 * `~/.pi/agent/telegram.json` (override: `PI_TELEGRAM_CONFIG`).
 * `PI_TELEGRAM_BOT_TOKEN` overrides the file's token in memory.
 *
 * The single-poller lock lives at `${configPath}.lock` (see
 * `resolveLockPath`) — a sibling file next to the resolved config path.
 */

import { randomUUID } from "node:crypto";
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
  // Remove any leftover temp file first: writeFile only applies `mode`
  // when creating the file, so a stale 0644 temp would keep its mode.
  await unlink(tmp).catch(() => {});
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
  // Unique temp name: concurrent refreshes must not clobber each other's
  // temp file before rename.
  const tmp = `${lockPath}.tmp.${process.pid}.${randomUUID()}`;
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

function isOurLock(lock: PollLock): boolean {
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
async function createFreshLock(lockPath: string, fresh: PollLock): Promise<boolean> {
  const handle = await open(lockPath, "wx");
  try {
    await handle.writeFile(lockJson(fresh), "utf8");
  } finally {
    await handle.close();
  }
  return true;
}

/**
 * Take over a stale/missing lock via exclusive creation: remove the stale
 * file, then create a fresh one with `wx` so only one concurrent
 * contender wins. Re-check staleness just before unlinking so a freshly
 * taken-over lock is not deleted by a stale contender.
 */
async function takeOverLock(lockPath: string, fresh: PollLock): Promise<boolean> {
  const existing = await readLock(lockPath);
  if (existing !== null && !isStale(existing, Date.now(), isProcessAlive(existing.pid))) {
    return false;
  }
  await unlink(lockPath).catch(() => {});
  try {
    await createFreshLock(lockPath, fresh);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      // Another contender won the exclusive creation; only claim it if it is ours.
      const winner = await readLock(lockPath);
      return winner !== null && isOurLock(winner);
    }
    return false;
  }
}

export async function acquirePollLock(path?: string, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const now = Date.now();
  const fresh: PollLock = { pid: process.pid, sessionId, startedAt: now, heartbeatAt: now };
  try {
    await mkdir(dirname(lockPath), { recursive: true });
    await createFreshLock(lockPath, fresh);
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
  if (existing && isOurLock(existing)) {
    try {
      await writeLockAtomic(lockPath, { ...existing, heartbeatAt: Date.now() });
      debugLog(`refreshed own lock ${lockPath} (pid ${process.pid})`);
      return true;
    } catch {
      return false;
    }
  }
  if (existing === null || isStale(existing, Date.now(), isProcessAlive(existing.pid))) {
    const now2 = Date.now();
    const fresh2: PollLock = { ...fresh, startedAt: now2, heartbeatAt: now2 };
    if (await takeOverLock(lockPath, fresh2)) {
      debugLog(
        existing === null
          ? `took over missing/corrupt lock ${lockPath} (pid ${process.pid})`
          : `took over stale lock ${lockPath} (holder pid ${existing.pid}, alive ${isProcessAlive(existing.pid)}, heartbeat age ${Date.now() - existing.heartbeatAt}ms)`,
      );
      return true;
    }
    debugLog(`takeover lost: another contender won the stale lock ${lockPath}`);
    return false;
  }
  debugLog(
    `refused: held by pid ${existing!.pid} (session ${existing!.sessionId}, heartbeat age ${Date.now() - existing!.heartbeatAt}ms)`,
  );
  return false;
}

/**
 * Steal a foreign lock via atomic rename: renaming the existing lock to a
 * unique backup lets only one contender claim it (the others get ENOENT),
 * then exclusive creation picks the winner. Returns true only when this
 * process now holds the lock.
 */
async function stealLock(lockPath: string, fresh: PollLock): Promise<boolean> {
  const backup = `${lockPath}.stolen.${process.pid}.${randomUUID()}`;
  try {
    await rename(lockPath, backup);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // The lock vanished (released or stolen by a winner): retry exclusive creation.
      try {
        await createFreshLock(lockPath, fresh);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") {
          const winner = await readLock(lockPath);
          return winner !== null && isOurLock(winner);
        }
        return false;
      }
    }
    return false;
  }
  try {
    await createFreshLock(lockPath, fresh);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const winner = await readLock(lockPath);
      return winner !== null && isOurLock(winner);
    }
    return false;
  } finally {
    await unlink(backup).catch(() => {});
  }
}

/**
 * Acquire the single-poller lock explicitly (manual activation): steal a
 * live foreign holder's lock, refresh our own lock, or create a fresh one.
 * Returns true only when this process now holds the lock.
 */
export async function acquirePollLockForce(path?: string, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const now = Date.now();
  const fresh: PollLock = { pid: process.pid, sessionId, startedAt: now, heartbeatAt: now };
  try {
    await mkdir(dirname(lockPath), { recursive: true });
    await createFreshLock(lockPath, fresh);
    debugLog(`acquired fresh lock ${lockPath} (pid ${process.pid})`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      debugLog(`force acquire failed (non-EEXIST: ${(error as NodeJS.ErrnoException).code ?? error})`);
      return false;
    }
  }
  const existing = await readLock(lockPath);
  if (existing && isOurLock(existing)) {
    try {
      await writeLockAtomic(lockPath, { ...existing, heartbeatAt: Date.now() });
      debugLog(`refreshed own lock ${lockPath} (pid ${process.pid})`);
      return true;
    } catch {
      return false;
    }
  }
  if (await stealLock(lockPath, fresh)) {
    debugLog(
      existing
        ? `stole lock ${lockPath} from pid ${existing.pid} (session ${existing.sessionId})`
        : `took over missing/corrupt lock ${lockPath} (pid ${process.pid})`,
    );
    return true;
  }
  debugLog(`steal lost: another contender won ${lockPath}`);
  return false;
}

/** Refresh the heartbeat of our own lock; returns false when the lock is not ours. */
export async function refreshPollLock(path?: string, sessionId = ""): Promise<boolean> {
  const lockPath = path ?? resolveLockPath();
  const existing = await readLock(lockPath);
  if (!existing || !isOurLock(existing)) {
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
 * (Unique write temps are left behind harmlessly; deleting a shared
 * temp name here could clobber a concurrent writer's temp file.)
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
  return true;
}
