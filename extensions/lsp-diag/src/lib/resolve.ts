/**
 * Binary resolution, project-root discovery, and server picking. Project-local
 * binaries are only considered for trusted projects, so a repository cannot
 * execute a committed binary without consent.
 */

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, basename } from "node:path";
import { ruleMatches, type ServerRule } from "./config.ts";
import { BINARY_CACHE_TTL_MS, BINARY_MISS_TTL_MS, BLOCKING_BUDGET_MS } from "./limits.ts";

export function executableNames(binary: string): string[] {
  if (process.platform !== "win32") return [binary];
  const pathext = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean);
  const names = new Set<string>([binary]);
  for (const ext of pathext) {
    names.add(binary + ext.toLowerCase());
    names.add(binary + ext.toUpperCase());
  }
  return [...names];
}

export function isExecutable(path: string): boolean {
  try {
    // Directories pass X_OK on Unix; only regular files can be spawned.
    if (!statSync(path).isFile()) return false;
    accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableIn(dir: string, binary: string): string | undefined {
  for (const name of executableNames(binary)) {
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

function binaryInPath(binary: string): string | undefined {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const found = findExecutableIn(dir, binary);
    if (found) return found;
  }
  return undefined;
}

/**
 * Where user-level toolchains install binaries. Only consulted after `PATH`, so
 * an explicit `PATH` entry always wins. Covers launches with a minimal `PATH`
 * (GUI, systemd, non-login shells).
 */
function toolchainDirs(): string[] {
  const home = homedir();
  const dirs = [
    process.env.CONDA_PREFIX &&
      join(process.env.CONDA_PREFIX, process.platform === "win32" ? "Scripts" : "bin"),
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
    join(home, "go", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".deno", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".asdf", "shims"),
    join(home, ".volta", "bin"),
    join(home, ".nix-profile", "bin"),
    "/nix/var/nix/profiles/default/bin",
  ];
  return dirs.filter((dir): dir is string => !!dir);
}

const binaryCache = new Map<string, { path: string; expires: number }>();

/**
 * Return the executable path for `binary`. Positive results are cached for a
 * minute; misses for a few seconds, so a newly installed server is picked up
 * without restarting the session.
 */
export function binaryForProject(
  binary: string,
  projectRoot: string,
  trusted: boolean,
): string | undefined {
  const key = `${binary}\0${projectRoot}\0${trusted ? "1" : "0"}`;
  const cached = binaryCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.path || undefined;
  const found = findBinaryForProject(binary, projectRoot, trusted);
  if (binaryCache.size > 1000) binaryCache.clear();
  binaryCache.set(key, {
    path: found ?? "",
    expires: Date.now() + (found ? BINARY_CACHE_TTL_MS : BINARY_MISS_TTL_MS),
  });
  return found;
}

function findBinaryForProject(
  binary: string,
  projectRoot: string,
  trusted: boolean,
): string | undefined {
  // A configured path is used as-is; joining it onto every search directory
  // would produce a path that never exists.
  if (isAbsolute(binary) || binary.includes("/") || binary.includes("\\")) {
    const candidate = isAbsolute(binary) ? binary : resolve(projectRoot, binary);
    return isExecutable(candidate) ? candidate : undefined;
  }
  // An activated virtual environment is user-controlled, not project-controlled.
  const virtualEnv = process.env.VIRTUAL_ENV;
  if (virtualEnv) {
    const found = findExecutableIn(
      process.platform === "win32" ? join(virtualEnv, "Scripts") : join(virtualEnv, "bin"),
      binary,
    );
    if (found) return found;
  }

  if (trusted) {
    const venvDirs =
      process.platform === "win32"
        ? [join(".venv", "Scripts"), join("venv", "Scripts")]
        : [join(".venv", "bin"), join("venv", "bin")];
    for (const venv of venvDirs) {
      const found = findExecutableIn(join(projectRoot, venv), binary);
      if (found) return found;
    }
    // Hoisted dependencies (monorepos) live in an ancestor `node_modules/.bin`.
    let dir = projectRoot;
    for (let depth = 0; depth < 5; depth++) {
      const found = findExecutableIn(join(dir, "node_modules", ".bin"), binary);
      if (found) return found;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const fromPath = binaryInPath(binary);
  if (fromPath) return fromPath;

  for (const dir of toolchainDirs()) {
    const found = findExecutableIn(dir, binary);
    if (found) return found;
  }
  return undefined;
}

const rootCache = new Map<string, string>();

export function findProjectRoot(filePath: string, rootMarkers: string[], fallback: string): string {
  const start = dirname(filePath);
  const cacheKey = `${start}\0${fallback}\0${rootMarkers.join("\0")}`;
  const cached = rootCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let dir = start;
  let result = fallback;
  let found = false;
  for (;;) {
    for (const marker of rootMarkers) {
      try {
        accessSync(join(dir, marker));
        result = dir;
        found = true;
        break;
      } catch {
        // keep looking
      }
    }
    if (found) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (rootCache.size > 1000) rootCache.clear();
  rootCache.set(cacheKey, result);
  return result;
}

/** Drop cached resolutions so a new session re-scans the project. */
export function clearCaches(): void {
  rootCache.clear();
  binaryCache.clear();
}

/** True when `child` is `parent` or lives underneath it. */
export function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** True when neither path is outside the other's tree. */
export function sameLineage(a: string, b: string): boolean {
  return isWithin(a, b) || isWithin(b, a);
}

export function satisfiesRequires(rule: ServerRule, root: string): boolean {
  if (!rule.requires || rule.requires.length === 0) return true;
  return rule.requires.some((marker) => {
    try {
      accessSync(join(root, marker));
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Resolve `check` within `ms`, treating a slow check as "not accepted". The
 * underlying probe keeps running and warms its cache for the next call.
 */
export async function acceptsWithin(
  check: (binary: string) => boolean | Promise<boolean>,
  binary: string,
  ms: number,
): Promise<boolean> {
  const result = check(binary);
  if (typeof result === "boolean") return result;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([result, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface PickedServer {
  rule: ServerRule;
  binary: string;
}

/**
 * Pick the first eligible rule that claims the file and has a resolvable binary.
 * Declaration order is priority: built-ins first, then config entries.
 */
export async function pickRule(
  filePath: string,
  rules: ServerRule[],
  root: string,
  trusted: boolean,
): Promise<PickedServer | undefined> {
  const ext = extname(filePath).toLowerCase();
  const name = basename(filePath);

  const candidates = rules.filter(
    (rule) => ruleMatches(rule, ext, name) && satisfiesRequires(rule, root),
  );

  for (const rule of candidates) {
    let binary: string | undefined;
    for (const candidate of rule.binaries) {
      binary = binaryForProject(candidate, root, trusted);
      if (binary) break;
    }
    if (!binary) continue;
    // The gate applies to the rule, not to the search: a project pinning an
    // older `tsc` must fall through to another server rather than silently
    // running a newer compiler from PATH against it.
    if (rule.accepts && !(await acceptsWithin(rule.accepts, binary, BLOCKING_BUDGET_MS))) continue;
    return { rule, binary };
  }
  return undefined;
}