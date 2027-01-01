import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadTelegramConfig,
  resolveConfigPath,
  resolveLockPath,
  saveTelegramConfig,
} from "../extensions/telegram/src/lib/config-io.ts";
import { DEFAULT_CONFIG, type TelegramConfig } from "../extensions/telegram/src/lib/config.ts";

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "telegram-config-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("telegram config-io resolve", () => {
  it("resolves ~ to the telegram.json file, not the home directory", () => {
    expect(resolveConfigPath({ PI_TELEGRAM_CONFIG: "~" })).toBe(join(homedir(), "telegram.json"));
  });

  it("resolves ~/ paths relative to the home directory", () => {
    expect(resolveConfigPath({ PI_TELEGRAM_CONFIG: "~/sub/telegram.json" })).toBe(
      join(homedir(), "sub/telegram.json"),
    );
    expect(resolveConfigPath({ PI_TELEGRAM_CONFIG: "~/" })).toBe(join(homedir(), "telegram.json"));
  });

  it("keeps absolute paths and resolves relative paths from cwd", () => {
    expect(resolveConfigPath({ PI_TELEGRAM_CONFIG: "/tmp/x/telegram.json" })).toBe("/tmp/x/telegram.json");
    expect(resolveConfigPath({ PI_TELEGRAM_CONFIG: "sub/telegram.json" })).toBe(
      resolve(process.cwd(), "sub/telegram.json"),
    );
  });

  it("defaults to the agent dir from the passed env", () => {
    expect(resolveConfigPath({ PI_CODING_AGENT_DIR: "/tmp/agent-dir" })).toBe(
      join("/tmp/agent-dir", "telegram.json"),
    );
    expect(resolveConfigPath({})).toBe(join(homedir(), ".pi", "agent", "telegram.json"));
  });

  it("uses the passed env, not process.env, for the agent dir", () => {
    expect(resolveConfigPath({ PI_CODING_AGENT_DIR: "/tmp/passed" })).toBe(
      join("/tmp/passed", "telegram.json"),
    );
    expect(resolveLockPath({ PI_TELEGRAM_CONFIG: "/tmp/x/telegram.json" })).toBe(
      "/tmp/x/telegram.json.lock",
    );
  });
});

describe("telegram config-io load/save", () => {
  it("round-trips a saved config", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "nested", "telegram.json");
      const config: TelegramConfig = {
        botToken: "tok",
        ownerId: 123,
        enabled: false,
        lastUpdateId: 42,
      };
      await saveTelegramConfig(config, path);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect(await loadTelegramConfig(path)).toEqual(config);
    });
  });

  it("rewrites a leftover 0644 temp file with mode 0600", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "telegram.json");
      await writeFile(`${path}.tmp`, "leftover", { encoding: "utf8", mode: 0o644 });
      await chmod(`${path}.tmp`, 0o644);
      await saveTelegramConfig({ ...DEFAULT_CONFIG, botToken: "tok" }, path);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    });
  });

  it("returns defaults for a missing or corrupt file", async () => {
    await withTempDir(async (dir) => {
      expect(await loadTelegramConfig(join(dir, "missing.json"))).toEqual(DEFAULT_CONFIG);
      const corrupt = join(dir, "corrupt.json");
      await writeFile(corrupt, "{ not json", "utf8");
      expect(await loadTelegramConfig(corrupt)).toEqual(DEFAULT_CONFIG);
    });
  });

  it("applies the PI_TELEGRAM_BOT_TOKEN env override, trimmed", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "telegram.json");
      await saveTelegramConfig({ ...DEFAULT_CONFIG, botToken: "file-token", ownerId: 1 }, path);
      process.env.PI_TELEGRAM_BOT_TOKEN = "  env-token  ";
      expect((await loadTelegramConfig(path)).botToken).toBe("env-token");
      delete process.env.PI_TELEGRAM_BOT_TOKEN;
      expect((await loadTelegramConfig(path)).botToken).toBe("file-token");
    });
  });

  it("ignores a whitespace-only env token", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "telegram.json");
      await saveTelegramConfig({ ...DEFAULT_CONFIG, botToken: "file-token" }, path);
      process.env.PI_TELEGRAM_BOT_TOKEN = "   ";
      expect((await loadTelegramConfig(path)).botToken).toBe("file-token");
    });
  });
});
