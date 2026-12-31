/**
 * Telegram config file read/write. Default location:
 * `~/.pi/agent/telegram.json` (override: `PI_TELEGRAM_CONFIG`).
 * `PI_TELEGRAM_BOT_TOKEN` overrides the file's token in memory.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseTelegramConfig, type TelegramConfig } from "./config.ts";

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

/** Resolve the config file path (env override, else the agent-dir default). */
export function resolveConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PI_TELEGRAM_CONFIG?.trim();
  if (!override) return join(agentDir(), "telegram.json");
  if (override === "~") return join(homedir(), "telegram.json");
  if (override.startsWith("~/") || override.startsWith("~\\")) {
    const remainder = override.slice(2);
    return remainder ? join(homedir(), remainder) : join(homedir(), "telegram.json");
  }
  return isAbsolute(override) ? override : resolve(process.cwd(), override);
}

/**
 * Load config from the file (missing/corrupt file → defaults), applying the
 * `PI_TELEGRAM_BOT_TOKEN` env override when present.
 */
export async function loadTelegramConfig(path?: string): Promise<TelegramConfig> {
  const filePath = path ?? resolveConfigPath();
  let config: TelegramConfig;
  try {
    config = parseTelegramConfig(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    config = parseTelegramConfig(undefined);
  }
  const envToken = process.env.PI_TELEGRAM_BOT_TOKEN?.trim();
  if (envToken) config = { ...config, botToken: envToken };
  return config;
}

/** Write config via a temp file + rename so a crash never leaves a torn file. */
export async function saveTelegramConfig(config: TelegramConfig, path?: string): Promise<void> {
  const filePath = path ?? resolveConfigPath();
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + "\n", "utf8");
  await rename(tmp, filePath);
}
