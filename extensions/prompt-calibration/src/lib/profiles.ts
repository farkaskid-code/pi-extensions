/**
 * Pure calibration-profile schema, validation, and selection logic.
 *
 * A profile is model-specific (`provider/model-id`) and carries optional
 * guidelines and/or a thinking level. No profile active means stock Pi.
 */

export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type CalibrationThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface CalibrationProfile {
  guidelines?: string;
  thinkingLevel?: CalibrationThinkingLevel;
}

export interface ModelProfiles {
  default?: string;
  profiles: Record<string, CalibrationProfile>;
}

export interface ProfilesFile {
  version: 1;
  models: Record<string, ModelProfiles>;
}

export interface NormalizedProfiles {
  file: ProfilesFile;
  warnings: string[];
}

export type ProfileSelectionSource = "session" | "default" | "off" | "none";

export interface ProfileSelection {
  name?: string;
  profile?: CalibrationProfile;
  source: ProfileSelectionSource;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function emptyProfilesFile(): ProfilesFile {
  return { version: 1, models: {} };
}

export function modelKey(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}

export function normalizeGuidelines(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** A profile name is a bare identifier (no path separators, traversal, or prototype keys). */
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

export function isThinkingLevel(value: unknown): value is CalibrationThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function getModelProfiles(file: ProfilesFile, key: string): ModelProfiles | undefined {
  return hasOwn(file.models, key) ? file.models[key] : undefined;
}

function isValidModelKey(key: string): boolean {
  if (key !== key.trim()) return false;
  const slash = key.indexOf("/");
  return slash > 0 && slash < key.length - 1;
}

export function listProfileNames(modelProfiles: ModelProfiles | undefined): string[] {
  // Preserve the profiles file's insertion order: it is the cycle/menu order.
  return modelProfiles ? Object.keys(modelProfiles.profiles) : [];
}

export interface ThinkingModelLike {
  reasoning?: boolean;
  thinkingLevelMap?: {
    off?: string | null;
    minimal?: string | null;
    low?: string | null;
    medium?: string | null;
    high?: string | null;
    xhigh?: string | null;
    max?: string | null;
  };
}

/**
 * Mirror Pi's supported thinking levels for a model so the combined menu only
 * offers levels the model can actually use.
 */
export function getAvailableThinkingLevels(
  model: ThinkingModelLike | undefined,
): CalibrationThinkingLevel[] {
  if (!model) return [...THINKING_LEVELS];
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

/**
 * Validate and normalize a parsed profiles file. Invalid entries are skipped
 * and reported as warnings rather than failing the whole file.
 */
export function normalizeProfilesFile(raw: unknown): NormalizedProfiles {
  const warnings: string[] = [];
  const file = emptyProfilesFile();

  if (raw === undefined || raw === null) return { file, warnings };
  if (!isRecord(raw)) {
    warnings.push("profiles file must be a JSON object");
    return { file, warnings };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    warnings.push(`unsupported profiles version ${String(raw.version)}; expected 1`);
  }
  if (raw.models === undefined) return { file, warnings };
  if (!isRecord(raw.models)) {
    warnings.push('profiles "models" must be an object');
    return { file, warnings };
  }

  for (const [key, rawModel] of Object.entries(raw.models)) {
    if (!isValidModelKey(key)) {
      warnings.push(`ignoring model key "${key}": expected provider/model-id`);
      continue;
    }
    if (!isRecord(rawModel)) {
      warnings.push(`ignoring model "${key}": entry must be an object`);
      continue;
    }
    if (!isRecord(rawModel.profiles)) {
      warnings.push(`ignoring model "${key}": "profiles" must be an object`);
      continue;
    }

    const profiles: Record<string, CalibrationProfile> = {};
    for (const [name, rawProfile] of Object.entries(rawModel.profiles)) {
      if (!isProfileName(name)) {
        warnings.push(`ignoring profile "${key}/${name}": invalid name`);
        continue;
      }
      if (!isRecord(rawProfile)) {
        warnings.push(`ignoring profile "${key}/${name}": entry must be an object`);
        continue;
      }

      if (rawProfile.guidelines !== undefined && typeof rawProfile.guidelines !== "string") {
        warnings.push(
          `ignoring guidelines for "${key}/${name}": must be a string`,
        );
      }
      const guidelines = normalizeGuidelines(rawProfile.guidelines);
      let thinkingLevel: CalibrationThinkingLevel | undefined;
      if (rawProfile.thinkingLevel !== undefined && rawProfile.thinkingLevel !== null) {
        if (isThinkingLevel(rawProfile.thinkingLevel)) {
          thinkingLevel = rawProfile.thinkingLevel;
        } else {
          warnings.push(
            `ignoring profile "${key}/${name}": invalid thinkingLevel ${JSON.stringify(rawProfile.thinkingLevel)}`,
          );
          continue;
        }
      }
      if (!guidelines && !thinkingLevel) {
        warnings.push(`ignoring profile "${key}/${name}": needs guidelines or thinkingLevel`);
        continue;
      }

      profiles[name] = {
        ...(guidelines ? { guidelines } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      };
    }

    if (Object.keys(profiles).length === 0) continue;

    let defaultName: string | undefined;
    if (rawModel.default !== undefined) {
      if (typeof rawModel.default !== "string" || !hasOwn(profiles, rawModel.default)) {
        warnings.push(
          `ignoring default for "${key}": unknown profile ${JSON.stringify(rawModel.default)}`,
        );
      } else {
        defaultName = rawModel.default;
      }
    }

    file.models[key] = {
      ...(defaultName ? { default: defaultName } : {}),
      profiles,
    };
  }

  return { file, warnings };
}

/**
 * Resolve the active profile for a model. `sessionSelection` is `undefined`
 * when the user has not chosen this session, `null` for an explicit off, or a
 * profile name. A stale session selection falls back to the model default.
 */
export function resolveProfileSelection(opts: {
  modelProfiles?: ModelProfiles;
  sessionSelection?: string | null;
}): ProfileSelection {
  const { modelProfiles, sessionSelection } = opts;

  if (sessionSelection === null) return { source: "off" };
  if (typeof sessionSelection === "string" && modelProfiles) {
    if (hasOwn(modelProfiles.profiles, sessionSelection)) {
      return {
        name: sessionSelection,
        profile: modelProfiles.profiles[sessionSelection],
        source: "session",
      };
    }
  }

  const defaultName = modelProfiles?.default;
  if (defaultName && modelProfiles && hasOwn(modelProfiles.profiles, defaultName)) {
    return {
      name: defaultName,
      profile: modelProfiles.profiles[defaultName],
      source: "default",
    };
  }

  return { source: "none" };
}

/** Cycle through profile names, wrapping around. */
export function cycleProfile(
  names: string[],
  current: string | undefined,
  direction: "next" | "prev",
): string | undefined {
  if (names.length === 0) return undefined;
  const index = current ? names.indexOf(current) : -1;
  if (index === -1) return direction === "next" ? names[0] : names[names.length - 1];
  const delta = direction === "next" ? 1 : -1;
  return names[(index + delta + names.length) % names.length];
}
