/**
 * Config loading (`~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`) and guidelines file reading.
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  envConfigPatch,
  mergeConfig,
  normalizeConfigPatch,
  type PromptCalibrationConfig,
  type PromptCalibrationConfigPatch,
} from "./config.ts";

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

export async function readGuidelinesFile(
  filePath: string,
  cwd: string,
): Promise<string | undefined> {
  const resolved = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  try {
    return await readFile(resolved, "utf8");
  } catch {
    return undefined;
  }
}
