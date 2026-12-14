/**
 * Config loading (`~/.pi/agent/delegate.json` and trusted `<cwd>/.pi/delegate.json`).
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  envConfigPatch,
  mergeDelegateConfig,
  normalizeConfigPatch,
  type DelegateConfig,
  type DelegateConfigPatch,
} from "./config.ts";
import { CONFIG_TTL_MS } from "./limits.ts";

export const PROJECT_CONFIG_REL = join(".pi", "delegate.json");

function globalConfigPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "delegate.json");
}

async function readPatch(path: string): Promise<DelegateConfigPatch> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    return normalizeConfigPatch(raw);
  } catch {
    return {};
  }
}

const cache = new Map<string, { patch: DelegateConfigPatch; expires: number }>();

async function cachedPatch(key: string, path: string): Promise<DelegateConfigPatch> {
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
 * Load effective delegate configuration for `cwd`. Project-local
 * `.pi/delegate.json` is only consulted when `projectTrusted` is true.
 */
export async function loadDelegateConfig(
  cwd: string,
  projectTrusted: boolean,
): Promise<DelegateConfig> {
  const globalPath = globalConfigPath();
  const globalPatch = await cachedPatch(`global:${globalPath}`, globalPath);
  const projectPatch = projectTrusted
    ? await cachedPatch(`project:${cwd}`, join(cwd, PROJECT_CONFIG_REL))
    : undefined;
  return mergeDelegateConfig(globalPatch, projectPatch, envConfigPatch(process.env));
}
