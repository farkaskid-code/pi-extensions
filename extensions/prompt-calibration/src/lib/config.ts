/**
 * Pure configuration schema, validation, and merging for the
 * prompt-calibration extension.
 */

export interface PromptCalibrationConfigPatch {
  piDocs?: boolean;
  guidelines?: string;
  guidelinesFile?: string;
}

export interface PromptCalibrationConfig {
  piDocs: boolean;
  guidelines?: string;
  guidelinesFile?: string;
}

export const DEFAULT_CONFIG: PromptCalibrationConfig = {
  piDocs: false,
};

export function normalizeConfigPatch(raw: unknown): PromptCalibrationConfigPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: PromptCalibrationConfigPatch = {};

  if (typeof obj.piDocs === "boolean") patch.piDocs = obj.piDocs;
  if (typeof obj.guidelines === "string" && obj.guidelines.trim()) {
    patch.guidelines = obj.guidelines.trim();
  }
  if (typeof obj.guidelinesFile === "string" && obj.guidelinesFile.trim()) {
    patch.guidelinesFile = obj.guidelinesFile.trim();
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

  const file = env.PI_PROMPT_CALIBRATION_GUIDELINES_FILE?.trim();
  if (file) patch.guidelinesFile = file;

  return patch;
}

/**
 * Merge patches in precedence order (global, project, env). A patch that sets
 * `guidelines` clears `guidelinesFile` and vice versa, so the last source wins.
 */
export function mergeConfig(
  ...patches: Array<PromptCalibrationConfigPatch | undefined>
): PromptCalibrationConfig {
  const merged: PromptCalibrationConfig = { ...DEFAULT_CONFIG };

  for (const patch of patches) {
    if (!patch) continue;
    if (patch.piDocs !== undefined) merged.piDocs = patch.piDocs;
    if (patch.guidelines !== undefined) {
      merged.guidelines = patch.guidelines;
      delete merged.guidelinesFile;
    }
    if (patch.guidelinesFile !== undefined) {
      merged.guidelinesFile = patch.guidelinesFile;
      delete merged.guidelines;
    }
  }

  return merged;
}
