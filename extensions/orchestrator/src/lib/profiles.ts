/**
 * Calibration-profile lookup for session worker defaults. The parent resolves
 * profiles from `calibration-profiles.json` (the same file prompt-calibration
 * uses); the worker itself never loads prompt-calibration.
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isModelSpec, type ThinkingLevel } from "./config.ts";
import { ENV_CALIBRATION_PROFILES_FILE } from "./limits.ts";

export interface CalibrationProfile {
  guidelines?: string;
  thinkingLevel?: ThinkingLevel;
}

export interface ModelProfiles {
  default?: string;
  profiles: Record<string, CalibrationProfile>;
}

export interface ProfilesFile {
  version: 1;
  models: Record<string, ModelProfiles>;
}

export interface ResolvedWorkerProfile {
  profileName?: string;
  guidelines?: string;
  thinkingLevel?: ThinkingLevel;
  missing?: boolean;
  available?: string[];
}

export function emptyProfilesFile(): ProfilesFile {
  return { version: 1, models: {} };
}

export function isProfileName(name: string): boolean {
  return (
    /^[A-Za-z0-9._-]+$/.test(name) &&
    name !== "." &&
    name !== ".." &&
    name !== "__proto__" &&
    name !== "constructor" &&
    name !== "prototype"
  );
}

export function getModelProfiles(file: ProfilesFile, key: string): ModelProfiles | undefined {
  return Object.prototype.hasOwnProperty.call(file.models, key) ? file.models[key] : undefined;
}

export function listProfileNames(modelProfiles: ModelProfiles | undefined): string[] {
  return modelProfiles ? Object.keys(modelProfiles.profiles) : [];
}

/** Validate and normalize a parsed profiles file, skipping invalid entries. */
export function normalizeProfilesFile(raw: unknown): ProfilesFile {
  const file = emptyProfilesFile();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return file;
  const root = raw as Record<string, unknown>;
  if (!root.models || typeof root.models !== "object" || Array.isArray(root.models)) return file;

  for (const [key, rawModel] of Object.entries(root.models as Record<string, unknown>)) {
    if (!isModelSpec(key)) continue;
    if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) continue;
    const modelObj = rawModel as Record<string, unknown>;
    if (!modelObj.profiles || typeof modelObj.profiles !== "object" || Array.isArray(modelObj.profiles)) continue;

    const profiles: Record<string, CalibrationProfile> = {};
    for (const [name, rawProfile] of Object.entries(modelObj.profiles as Record<string, unknown>)) {
      if (!isProfileName(name)) continue;
      if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) continue;
      const p = rawProfile as Record<string, unknown>;
      const guidelines = typeof p.guidelines === "string" && p.guidelines.trim() ? p.guidelines.trim() : undefined;
      let thinkingLevel: ThinkingLevel | undefined;
      if (typeof p.thinkingLevel === "string" && p.thinkingLevel) {
        const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
        if (levels.includes(p.thinkingLevel)) thinkingLevel = p.thinkingLevel as ThinkingLevel;
        else continue;
      }
      if (!guidelines && !thinkingLevel) continue;
      profiles[name] = {
        ...(guidelines ? { guidelines } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      };
    }
    if (Object.keys(profiles).length === 0) continue;
    const entry: ModelProfiles = { profiles };
    if (typeof modelObj.default === "string" && Object.prototype.hasOwnProperty.call(profiles, modelObj.default)) {
      entry.default = modelObj.default;
    }
    file.models[key] = entry;
  }
  return file;
}

export function defaultProfilesPath(env: Record<string, string | undefined>, cwd: string): string {
  const override = env[ENV_CALIBRATION_PROFILES_FILE]?.trim();
  if (override) {
    const expanded =
      override === "~"
        ? homedir()
        : override.startsWith("~/") || override.startsWith("~\\")
          ? join(homedir(), override.slice(2))
          : override;
    return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  }
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "calibration-profiles.json");
}

export async function loadCalibrationProfilesFile(path: string): Promise<ProfilesFile> {
  try {
    return normalizeProfilesFile(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return emptyProfilesFile();
  }
}

/**
 * Resolve a profile for a model. `undefined` means use the model's default;
 * `null` means explicitly no profile; a name means an explicit profile.
 * A missing explicit profile reports `missing` with the available names.
 */
export function resolveProfile(
  file: ProfilesFile,
  model: string,
  profile?: string | null,
): ResolvedWorkerProfile {
  if (profile === null) return {};
  const modelProfiles = getModelProfiles(file, model);
  const name = profile ?? modelProfiles?.default;
  if (!name) return {};
  const entry = modelProfiles?.profiles[name];
  if (!entry) {
    return { missing: true, profileName: name, available: listProfileNames(modelProfiles) };
  }
  return {
    profileName: name,
    ...(entry.guidelines ? { guidelines: entry.guidelines } : {}),
    ...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
  };
}

export type WorkerCommand =
  | { kind: "status" }
  | { kind: "clear" }
  | { kind: "set"; model: string; profile?: string | null }
  | { kind: "error"; message: string };

/** Parse `/orchestrator worker ...`, preserving model/profile case.
 * The legacy `children` subcommand is accepted as an alias for one release. */
export function parseWorkerCommand(args: string): WorkerCommand {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  if (tokens[0]?.toLowerCase() !== "worker" && tokens[0]?.toLowerCase() !== "children") {
    return {
      kind: "error",
      message: "orchestrator: usage /orchestrator worker <provider/model-id> [profile|off] | off | status",
    };
  }
  if (tokens.length === 2 && tokens[1].toLowerCase() === "status") return { kind: "status" };
  if (tokens.length === 2 && tokens[1].toLowerCase() === "off") return { kind: "clear" };
  if (tokens.length !== 2 && tokens.length !== 3) {
    return {
      kind: "error",
      message: "orchestrator: usage /orchestrator worker <provider/model-id> [profile|off] | off | status",
    };
  }
  if (!isModelSpec(tokens[1])) {
    return { kind: "error", message: `orchestrator: model must be provider/model-id, got "${tokens[1]}"` };
  }
  if (tokens.length === 2) return { kind: "set", model: tokens[1] };
  if (tokens[2].toLowerCase() === "off") return { kind: "set", model: tokens[1], profile: null };
  if (!isProfileName(tokens[2])) {
    return { kind: "error", message: `orchestrator: invalid profile name "${tokens[2]}"` };
  }
  return { kind: "set", model: tokens[1], profile: tokens[2] };
}
