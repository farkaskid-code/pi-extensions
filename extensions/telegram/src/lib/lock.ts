/**
 * Single-poller lock: one bot polls from one session at a time.
 * First-wins — a session that cannot acquire the lock must not poll.
 * The lock is a small JSON file next to the config file
 * (`${configPath}.lock`, see `resolveLockPath` in config-io.ts).
 */

export const LOCK_STALE_MS = 60_000;
export const LOCK_HEARTBEAT_MS = 15_000;

export interface PollLock {
  /** PID of the process holding the lock. */
  pid: number;
  /** Session id of the holder ("" when unknown). */
  sessionId: string;
  /** Epoch ms when the lock was first acquired. */
  startedAt: number;
  /** Epoch ms of the most recent heartbeat. */
  heartbeatAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Parse a raw lock value (e.g. parsed JSON). Returns null when malformed. */
export function parsePollLock(raw: unknown): PollLock | null {
  if (!isRecord(raw)) return null;
  if (!isPositiveInt(raw.pid)) return null;
  if (typeof raw.sessionId !== "string") return null;
  if (!isFiniteNumber(raw.startedAt) || !isFiniteNumber(raw.heartbeatAt)) return null;
  return {
    pid: raw.pid,
    sessionId: raw.sessionId,
    startedAt: raw.startedAt,
    heartbeatAt: raw.heartbeatAt,
  };
}

/**
 * True when the lock is stale: the holder's heartbeat is older than
 * `LOCK_STALE_MS`, or the holder process is no longer alive (`alive`).
 */
export function isStale(lock: PollLock, now: number, alive: boolean): boolean {
  return !alive || now - lock.heartbeatAt > LOCK_STALE_MS;
}

/** True when `pid` appears to be a live process (signal 0 probe). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
