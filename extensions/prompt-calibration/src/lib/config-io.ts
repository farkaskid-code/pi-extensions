/**
 * Config loading (`~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`) and calibration profiles file I/O.
 */

import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  envConfigPatch,
  mergeConfig,
  normalizeConfigPatch,
  type PromptCalibrationConfig,
  type PromptCalibrationConfigPatch,
} from "./config.ts";
import {
  emptyProfilesFile,
  normalizeProfilesFile,
  type ProfilesFile,
} from "./profiles.ts";

export const PROJECT_CONFIG_REL = join(".pi", "prompt-calibration.json");

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function globalConfigPath(): string {
  return join(agentDir(), "prompt-calibration.json");
}

function defaultProfilesPath(): string {
  return join(agentDir(), "calibration-profiles.json");
}

function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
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

/** Resolve the profiles file path (defaults to `~/.pi/agent/calibration-profiles.json`). */
export function resolveProfilesFile(profilesFile: string | undefined, cwd: string): string {
  if (!profilesFile) return defaultProfilesPath();
  const expanded = expandHome(profilesFile);
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

export interface ProfilesStat {
  exists: boolean;
  mtimeMs?: number;
  size?: number;
  error?: string;
}

export async function statProfilesFile(path: string): Promise<ProfilesStat> {
  try {
    const info = await stat(path);
    return { exists: true, mtimeMs: info.mtimeMs, size: info.size };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return { exists: false };
    const message = err instanceof Error ? err.message : String(err);
    return { exists: false, error: message };
  }
}

export interface LoadedProfiles {
  file: ProfilesFile;
  warnings: string[];
  exists: boolean;
  mtimeMs?: number;
  size?: number;
}

export async function loadProfilesFile(path: string): Promise<LoadedProfiles> {
  const info = await statProfilesFile(path);
  if (!info.exists) {
    return {
      file: emptyProfilesFile(),
      warnings: info.error ? [`failed to stat profiles file ${path}: ${info.error}`] : [],
      exists: false,
    };
  }
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text);
    const { file, warnings } = normalizeProfilesFile(parsed);
    return { file, warnings, exists: true, mtimeMs: info.mtimeMs, size: info.size };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      file: emptyProfilesFile(),
      warnings: [`failed to read profiles file ${path}: ${message}`],
      exists: true,
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
  }
}

export async function saveProfilesFile(path: string, file: ProfilesFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  try {
    await rename(temp, path);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
}

export type UpdateDefaultResult = { ok: true } | { ok: false; error: string };

/**
 * Set or clear a model's default profile in the raw profiles file, preserving
 * unknown fields. Refuses to overwrite invalid JSON.
 */
export async function updateDefaultInProfilesFile(
  path: string,
  modelKey: string,
  profileName: string | undefined,
): Promise<UpdateDefaultResult> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `cannot read profiles file ${path}: ${message}` };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `profiles file is not valid JSON: ${message}` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "profiles file must be a JSON object" };
  }

  const root = raw as Record<string, unknown>;
  if (!root.models || typeof root.models !== "object" || Array.isArray(root.models)) {
    return { ok: false, error: 'profiles file has no "models" object' };
  }
  const models = root.models as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(models, modelKey)) {
    return { ok: false, error: `model "${modelKey}" not found in profiles file` };
  }
  const model = models[modelKey];
  if (!model || typeof model !== "object" || Array.isArray(model)) {
    return { ok: false, error: `model "${modelKey}" entry must be an object` };
  }
  const modelObj = model as Record<string, unknown>;

  if (profileName !== undefined) {
    const profiles = modelObj.profiles;
    if (
      !profiles ||
      typeof profiles !== "object" ||
      Array.isArray(profiles) ||
      !Object.prototype.hasOwnProperty.call(profiles, profileName)
    ) {
      return {
        ok: false,
        error: `profile "${profileName}" not found for model "${modelKey}"`,
      };
    }
    modelObj.default = profileName;
  } else {
    delete modelObj.default;
  }

  try {
    await saveProfilesFile(path, root as unknown as ProfilesFile);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `failed to write profiles file: ${message}` };
  }
  return { ok: true };
}
