/**
 * Pure menu-item construction for the combined calibration selector.
 *
 * Profiles come first (in file order), then an explicit "stock" entry (no
 * profile), then the raw thinking levels supported by the current model.
 */

import {
  type CalibrationThinkingLevel,
  type ModelProfiles,
  type ThinkingModelLike,
  getAvailableThinkingLevels,
  listProfileNames,
} from "./profiles.ts";

export type CalibrationMenuItemKind = "profile" | "off" | "level";

export interface CalibrationMenuItem {
  value: string;
  label: string;
  description?: string;
  kind: CalibrationMenuItemKind;
}

export const THINKING_LEVEL_DESCRIPTIONS: Record<CalibrationThinkingLevel, string> = {
  off: "No reasoning",
  minimal: "Very brief reasoning (~1k tokens)",
  low: "Light reasoning (~2k tokens)",
  medium: "Moderate reasoning (~8k tokens)",
  high: "Deep reasoning (~16k tokens)",
  xhigh: "Extra-high reasoning (~32k tokens)",
  max: "Maximum reasoning",
};

export function buildCalibrationMenuItems(opts: {
  modelProfiles?: ModelProfiles;
  model?: ThinkingModelLike;
}): CalibrationMenuItem[] {
  const { modelProfiles, model } = opts;
  const items: CalibrationMenuItem[] = listProfileNames(modelProfiles).map((name) => {
    const profile = modelProfiles!.profiles[name];
    return {
      value: `profile:${name}`,
      label: name,
      description: profile.thinkingLevel ? `profile · ${profile.thinkingLevel}` : "profile",
      kind: "profile",
    };
  });

  items.push({
    value: "stock",
    label: "stock",
    description: "no profile (stock Pi)",
    kind: "off",
  });

  for (const level of getAvailableThinkingLevels(model)) {
    items.push({
      value: `level:${level}`,
      label: level,
      description: THINKING_LEVEL_DESCRIPTIONS[level],
      kind: "level",
    });
  }

  return items;
}

export function currentCalibrationMenuValue(opts: {
  activeProfileName?: string;
  currentThinkingLevel: CalibrationThinkingLevel;
}): string {
  return opts.activeProfileName
    ? `profile:${opts.activeProfileName}`
    : `level:${opts.currentThinkingLevel}`;
}

export function parseCalibrationMenuValue(value: string): {
  kind: CalibrationMenuItemKind;
  name: string;
} {
  if (value === "stock") return { kind: "off", name: "stock" };
  if (value.startsWith("profile:")) {
    return { kind: "profile", name: value.slice("profile:".length) };
  }
  if (value.startsWith("level:")) {
    return { kind: "level", name: value.slice("level:".length) };
  }
  return { kind: "off", name: value };
}
