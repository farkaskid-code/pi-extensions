/**
 * Config loading (`~/.pi/agent/lsp.json` and trusted `<root>/.pi/lsp.json`).
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeServers, type LspServerConfig } from "./config.ts";
import { CONFIG_TTL_MS } from "./limits.ts";

/** Marker used to locate a project-local `.pi/lsp.json`. */
export const CONFIG_MARKER = join(".pi", "lsp.json");

/**
 * Shared with the `pi-lsp` package: `~/.pi/agent/lsp.json` is the user-level
 * server list. Project-local `<root>/.pi/lsp.json` is only read for trusted
 * projects.
 */
function globalConfigPath(): string {
  return join(homedir(), ".pi", "agent", "lsp.json");
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

async function loadGlobalServers(): Promise<LspServerConfig[]> {
  return normalizeServers(await readJsonFile(globalConfigPath()));
}

async function loadProjectServers(projectRoot: string): Promise<LspServerConfig[]> {
  return normalizeServers(await readJsonFile(join(projectRoot, CONFIG_MARKER)));
}

const configCache = new Map<string, { servers: LspServerConfig[]; expires: number }>();

async function cachedServers(
  key: string,
  load: () => Promise<LspServerConfig[]>,
): Promise<LspServerConfig[]> {
  const cached = configCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.servers;
  const servers = await load();
  configCache.set(key, { servers, expires: Date.now() + CONFIG_TTL_MS });
  return servers;
}

export function getGlobalServers(): Promise<LspServerConfig[]> {
  return cachedServers("global", loadGlobalServers);
}

/**
 * Project-local config can change the command that gets executed, so it is only
 * read for trusted projects.
 */
export function getProjectServers(projectRoot: string): Promise<LspServerConfig[]> {
  return cachedServers(`project:${projectRoot}`, () => loadProjectServers(projectRoot));
}