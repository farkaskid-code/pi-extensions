/**
 * Config loading (`~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`) and guidelines file reading.
 */

import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  envConfigPatch,
  mergeConfig,
  normalizeConfigPatch,
  type PromptCalibrationConfig,
  type PromptCalibrationConfigPatch,
} from "./config.ts";
import { isVariantName } from "./guidelines.ts";

export const PROJECT_CONFIG_REL = join(".pi", "prompt-calibration.json");

function globalConfigPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "prompt-calibration.json");
}

async function readPatch(path: string): Promise<PromptCalibrationConfigPatch> {
  try {
    return normalizeConfigPatch(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return {};
  }
}

/**
 * Load effective prompt-calibration configuration for `cwd`. Project-local
 * `.pi/prompt-calibration.json` is only consulted when `projectTrusted` is true.
 */
export async function loadPromptCalibrationConfig(
  cwd: string,
  projectTrusted: boolean,
): Promise<PromptCalibrationConfig> {
  const globalPatch = await readPatch(globalConfigPath());
  const projectPatch = projectTrusted
    ? await readPatch(join(cwd, PROJECT_CONFIG_REL))
    : undefined;
  return mergeConfig(globalPatch, projectPatch, envConfigPatch(process.env));
}

function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
}

export async function readGuidelinesFile(
  filePath: string,
  cwd: string,
): Promise<string | undefined> {
  const expanded = expandHome(filePath);
  const resolved = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  try {
    return await readFile(resolved, "utf8");
  } catch {
    return undefined;
  }
}

function defaultGuidelinesDir(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "guidelines");
}

/** Resolve the guidelines variant directory (defaults to `~/.pi/agent/guidelines`). */
export function resolveGuidelinesDir(dir: string | undefined, cwd: string): string {
  if (!dir) return defaultGuidelinesDir();
  const expanded = expandHome(dir);
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

/** List non-directory entries in the guidelines directory (empty on missing/unreadable dir). */
export async function listGuidelineFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Read a single variant by name; rejects path traversal and missing files. */
export async function readGuidelineVariant(
  dir: string,
  name: string,
): Promise<string | undefined> {
  if (!isVariantName(name)) return undefined;
  try {
    return await readFile(join(dir, `${name}.md`), "utf8");
  } catch {
    return undefined;
  }
}
