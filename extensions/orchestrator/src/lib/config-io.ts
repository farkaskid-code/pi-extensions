/**
 * Config loading (`~/.pi/agent/orchestrator.json` and trusted
 * `<cwd>/.pi/orchestrator.json`).
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  envConfigPatch,
  expandHomePath,
  mergeOrchestratorConfig,
  normalizeConfigPatch,
  type OrchestratorConfig,
  type OrchestratorConfigPatch,
} from "./config.ts";
import { CONFIG_TTL_MS } from "./limits.ts";

export const PROJECT_CONFIG_REL = join(".pi", "orchestrator.json");

function globalConfigPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "orchestrator.json");
}

async function readPatch(path: string): Promise<OrchestratorConfigPatch> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    return normalizeConfigPatch(raw);
  } catch {
    return {};
  }
}

const cache = new Map<string, { patch: OrchestratorConfigPatch; expires: number }>();

async function cachedPatch(key: string, path: string): Promise<OrchestratorConfigPatch> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.patch;
  const patch = await readPatch(path);
  cache.set(key, { patch, expires: Date.now() + CONFIG_TTL_MS });
  return patch;
}

export function clearConfigCache(): void {
  cache.clear();
}

/**
 * Load effective orchestrator configuration for `cwd`. Project-local
 * `.pi/orchestrator.json` is only consulted when `projectTrusted` is true.
 */
export async function loadOrchestratorConfig(
  cwd: string,
  projectTrusted: boolean,
): Promise<OrchestratorConfig> {
  const globalPath = globalConfigPath();
  const globalPatch = await cachedPatch(`global:${globalPath}`, globalPath);
  const projectPatch = projectTrusted
    ? await cachedPatch(`project:${cwd}`, join(cwd, PROJECT_CONFIG_REL))
    : undefined;
  const config = mergeOrchestratorConfig(
    globalPatch,
    projectPatch,
    envConfigPatch(process.env),
  );
  const home = homedir();
  if (config.debugDir) {
    config.debugDir = expandHomePath(config.debugDir, home);
  }
  config.childExtensions = config.childExtensions.map((ext) =>
    expandHomePath(ext, home),
  );
  return config;
}
