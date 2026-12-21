/**
 * Per-child agent directory used to enforce a child context budget through
 * Pi's native compaction settings.
 */

import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export interface PrepareChildAgentDirOptions {
  childId: string;
  contextBudget: number;
  modelContextWindow: number;
  modelKey: string;
  parentAgentDir?: string;
}

export interface PreparedChildAgentDir {
  dir: string;
  cleanup: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export async function prepareChildAgentDir(
  options: PrepareChildAgentDirOptions,
): Promise<PreparedChildAgentDir | undefined> {
  if (!Number.isFinite(options.contextBudget) || options.contextBudget <= 0) return undefined;
  if (!Number.isFinite(options.modelContextWindow) || options.modelContextWindow <= 0) {
    return undefined;
  }
  if (options.contextBudget >= options.modelContextWindow) return undefined;

  const parentDir =
    options.parentAgentDir?.trim() ||
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    join(homedir(), ".pi", "agent");
  const dir = await mkdtemp(join(tmpdir(), "pi-orch-agent-"));

  try {
    let settings: Record<string, unknown> = {};
    const settingsPath = join(parentDir, "settings.json");
    if (existsSync(settingsPath)) {
      try {
        const parsed = JSON.parse(await readFile(settingsPath, "utf8"));
        if (isRecord(parsed)) settings = parsed;
      } catch {
        // Start from empty settings if the parent settings file is invalid.
      }
    }

    const compaction = isRecord(settings.compaction) ? { ...settings.compaction } : {};
    const modelOverrides = isRecord(compaction.modelOverrides)
      ? { ...compaction.modelOverrides }
      : {};
    const existing = isRecord(modelOverrides[options.modelKey])
      ? { ...(modelOverrides[options.modelKey] as Record<string, unknown>) }
      : {};
    const reserveTokens = Math.max(
      0,
      Math.trunc(options.modelContextWindow - options.contextBudget),
    );
    const existingKeep =
      typeof existing.keepRecentTokens === "number"
        ? existing.keepRecentTokens
        : 20_000;
    const keepRecentTokens = Math.min(
      existingKeep,
      Math.max(1_000, Math.floor(options.contextBudget / 4)),
    );
    modelOverrides[options.modelKey] = {
      ...existing,
      reserveTokens,
      keepRecentTokens,
    };
    compaction.modelOverrides = modelOverrides;
    compaction.enabled = true;
    settings.compaction = compaction;

    await writeFile(
      join(dir, "settings.json"),
      `${JSON.stringify(settings, null, 2)}\n`,
      "utf8",
    );

    if (existsSync(parentDir)) {
      const entries = await readdir(parentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === "settings.json" || entry.name === "sessions") continue;
        const src = join(parentDir, entry.name);
        const dst = join(dir, entry.name);
        try {
          await symlink(src, dst);
        } catch {
          try {
            await cp(src, dst, { recursive: true });
          } catch {
            // Best-effort copy; missing optional resources should not block the child.
          }
        }
      }
    }

    return {
      dir,
      cleanup: async () => {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
