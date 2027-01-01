import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acquirePollLock,
  acquirePollLockForce,
  refreshPollLock,
  releasePollLock,
  resolveLockPath,
} from "../extensions/telegram/src/lib/config-io.ts";
import {
  isStale,
  LOCK_HEARTBEAT_MS,
  LOCK_STALE_MS,
  parsePollLock,
  type PollLock,
} from "../extensions/telegram/src/lib/lock.ts";

const LOCK: PollLock = { pid: 42, sessionId: "sess", startedAt: 1_000, heartbeatAt: 2_000 };

describe("poll lock parsing", () => {
  it("parses a valid lock", () => {
    expect(parsePollLock(LOCK)).toEqual(LOCK);
  });

  it("rejects malformed locks", () => {
    expect(parsePollLock(null)).toBeNull();
    expect(parsePollLock({ ...LOCK, pid: 0 })).toBeNull();
    expect(parsePollLock({ ...LOCK, pid: 1.5 })).toBeNull();
    expect(parsePollLock({ ...LOCK, sessionId: 42 })).toBeNull();
    expect(parsePollLock({ ...LOCK, heartbeatAt: "x" })).toBeNull();
  });
});

describe("poll lock staleness", () => {
  it("is stale when the heartbeat is older than LOCK_STALE_MS", () => {
    expect(isStale(LOCK, 2_000 + LOCK_STALE_MS, true)).toBe(false);
    expect(isStale(LOCK, 2_000 + LOCK_STALE_MS + 1, true)).toBe(true);
    expect(isStale(LOCK, 2_000, true)).toBe(false);
  });

  it("is stale when the holder is dead, regardless of heartbeat age", () => {
    expect(isStale(LOCK, 2_000, false)).toBe(true);
  });

  it("keeps the heartbeat interval below the staleness threshold", () => {
    expect(LOCK_HEARTBEAT_MS).toBeLessThan(LOCK_STALE_MS);
  });
});

describe("poll lock file operations", () => {
  // Use a fresh temp dir per test via helper.
  async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const d = await mkdtemp(join(tmpdir(), "telegram-lock-"));
    try {
      return await fn(d);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  }

  it("acquires, refreshes, and releases a lock", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      expect(await acquirePollLock(lockPath, "sess-1")).toBe(true);
      // Second acquire by the same pid/session refreshes instead of failing.
      expect(await acquirePollLock(lockPath, "sess-1")).toBe(true);
      expect(await refreshPollLock(lockPath, "sess-1")).toBe(true);
      // Refresh is pid-only: a session switch refreshes the same lock.
      expect(await refreshPollLock(lockPath, "other")).toBe(true);
      // Release only matches our pid/session.
      expect(await releasePollLock(lockPath, process.pid, "other")).toBe(false);
      expect(await releasePollLock(lockPath, process.pid, "sess-1")).toBe(true);
      expect(await releasePollLock(lockPath, process.pid, "sess-1")).toBe(false);
    });
  });

  it("refuses a foreign process while the first holds a fresh lock", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      const holder = spawn("sleep", ["60"]);
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        await writeFile(
          lockPath,
          JSON.stringify(
            { pid: holder.pid, sessionId: "holder", startedAt: Date.now(), heartbeatAt: Date.now() },
            null,
            2,
          ) + "\n",
        );
        expect(await acquirePollLock(lockPath, "second")).toBe(false);
      } finally {
        holder.kill();
      }
    });
  });

  it("takes over a dead holder's lock", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      await writeFile(
        lockPath,
        JSON.stringify(
          { pid: 999_999, sessionId: "dead", startedAt: Date.now(), heartbeatAt: Date.now() },
          null,
          2,
        ) + "\n",
      );
      expect(await acquirePollLock(lockPath, "second")).toBe(true);
    });
  });

  it("refreshes our own lock across a session switch (same pid, new sessionId)", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      expect(await acquirePollLock(lockPath, "sess-1")).toBe(true);
      expect(await acquirePollLock(lockPath, "sess-2")).toBe(true);
      expect(await refreshPollLock(lockPath, "sess-2")).toBe(true);
    });
  });

  it("force-acquires a fresh foreign lock (manual activation steals it)", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      const holder = spawn("sleep", ["60"]);
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        await writeFile(
          lockPath,
          JSON.stringify(
            { pid: holder.pid, sessionId: "holder", startedAt: Date.now(), heartbeatAt: Date.now() },
            null,
            2,
          ) + "\n",
        );
        expect(await acquirePollLockForce(lockPath, "second")).toBe(true);
        expect(await refreshPollLock(lockPath, "second")).toBe(true);
      } finally {
        holder.kill();
      }
    });
  });

  it("force-acquires with no lock and refreshes its own lock across a session switch", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "telegram.json.lock");
      expect(await acquirePollLockForce(lockPath, "sess-1")).toBe(true);
      expect(await acquirePollLockForce(lockPath, "sess-2")).toBe(true);
      expect(await refreshPollLock(lockPath, "sess-2")).toBe(true);
    });
  });

  it("acquires in a not-yet-created directory", async () => {
    await withTempDir(async (d) => {
      const lockPath = join(d, "nested", "telegram.json.lock");
      expect(await acquirePollLock(lockPath, "sess-1")).toBe(true);
    });
  });

  it("resolves the lock path as a sibling of the config path", () => {
    expect(resolveLockPath({ PI_TELEGRAM_CONFIG: "/tmp/x/telegram.json" })).toBe(
      "/tmp/x/telegram.json.lock",
    );
  });
});
