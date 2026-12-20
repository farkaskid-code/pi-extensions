/**
 * Pure configuration schema, validation, and merging for the
 * prompt-calibration extension.
 */

export interface PromptCalibrationConfigPatch {
  piDocs?: boolean;
  profilesFile?: string;
}

export interface PromptCalibrationConfig {
  piDocs: boolean;
  profilesFile?: string;
}

export const DEFAULT_CONFIG: PromptCalibrationConfig = {
  piDocs: false,
};

export function normalizeConfigPatch(raw: unknown): PromptCalibrationConfigPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: PromptCalibrationConfigPatch = {};

  if (typeof obj.piDocs === "boolean") patch.piDocs = obj.piDocs;
  if (typeof obj.profilesFile === "string" && obj.profilesFile.trim()) {
    patch.profilesFile = obj.profilesFile.trim();
  }

  return patch;
}

export function envConfigPatch(
  env: Record<string, string | undefined>,
): PromptCalibrationConfigPatch {
  const patch: PromptCalibrationConfigPatch = {};

  const docs = env.PI_PROMPT_CALIBRATION_DOCS?.trim().toLowerCase();
  if (docs === "1" || docs === "true" || docs === "on") patch.piDocs = true;
  else if (docs === "0" || docs === "false" || docs === "off") patch.piDocs = false;

  const profilesFile = env.PI_PROMPT_CALIBRATION_PROFILES_FILE?.trim();
  if (profilesFile) patch.profilesFile = profilesFile;

  return patch;
}

/** Merge patches in precedence order (global, project, env). */
export function mergeConfig(
  ...patches: Array<PromptCalibrationConfigPatch | undefined>
): PromptCalibrationConfig {
  const merged: PromptCalibrationConfig = { ...DEFAULT_CONFIG };

  for (const patch of patches) {
    if (!patch) continue;
    if (patch.piDocs !== undefined) merged.piDocs = patch.piDocs;
    if (patch.profilesFile !== undefined) merged.profilesFile = patch.profilesFile;
  }

  return merged;
}
