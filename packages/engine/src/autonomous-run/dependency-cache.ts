/**
 * FNXC:AutonomousRunDependencies 2026-12-22-10:58:
 * P-08 (FA-2, documented and source-confirmed by the Claude-3 frontend audit): install commands run in the OS sandbox with no network, yet every package.json with dependencies got an `npm ci`/`npm install` that could only fail, ending the run after planning spend.
 * Operator requirement (frontend runtime authorization, 2026-12-22): a reproducible dependency preparation and offline installation workflow for ordinary lockfile-based JavaScript repositories, without granting unrestricted network access to candidate code.
 * Design:
 * - preparation happens outside the run, on a trusted host with registry access (Claude-5 owns the infrastructure): `scripts/fusion-prepare-dependency-cache.mjs` copies only the manifest and lockfile, fetches with lifecycle scripts disabled, and verifies a second, offline install from the cache;
 * - a run gets the prepared cache with `--dependency-cache <dir>` (or FUSION_DEPENDENCY_CACHE); the directory is bound read-only into the install, verify and app sandboxes as part of the approved runtime, with package-manager settings that force offline installs from it;
 * - the only writable location inside it is pnpm's project registry (`pnpm-store/v10/projects`), covered by a per-command tmpfs, so a candidate can never plant or alter a cached package;
 * - candidate code still has no network: a lockfile the cache does not cover fails the install with the package manager's offline error, never a download.
 * Cache layout: `npm/` (npm's cacache), `pnpm-store/v10/` (pnpm store, with an empty `projects/`), `yarn/` (yarn cache folder), optional `fusion-dependency-cache.json` (lockfile digests recorded by the preparation script).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { SandboxRuntime } from "./runtimes.js";

export const DEPENDENCY_CACHE_MANIFEST = "fusion-dependency-cache.json";
/** Lockfiles the workflow supports, with the package manager that owns each. */
export const LOCKFILES = { "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn" } as const;
export type PackageManager = (typeof LOCKFILES)[keyof typeof LOCKFILES];

export interface DependencyCacheManifest {
  version: 1;
  /** sha256 of each lockfile the cache was prepared (and verified offline) for. */
  lockfiles: Array<{ name: string; sha256: string; manager: PackageManager; preparedAt: string }>;
}

export interface DependencyCache {
  dir: string;
  managers: PackageManager[];
  env: Record<string, string>;
  scratch: string[];
  manifest?: DependencyCacheManifest;
}

const FORBIDDEN = /^\/(etc|proc|dev|sys|run|usr|bin|lib|lib64)?(\/|$)/;

/** Validate an operator-supplied cache directory; returns problems instead of a partial cache. */
export async function loadDependencyCache(path: string): Promise<{ cache?: DependencyCache; problems: string[] }> {
  if (!isAbsolute(path)) return { problems: [`dependency cache ${path} must be an absolute path`] };
  let dir: string;
  try {
    dir = realpathSync.native(resolve(path));
  } catch {
    return { problems: [`dependency cache ${path} does not exist`] };
  }
  if (!lstatSync(dir).isDirectory() || FORBIDDEN.test(dir)) return { problems: [`dependency cache ${path} is not a usable directory`] };
  const problems: string[] = [];
  const managers: PackageManager[] = [];
  const env: Record<string, string> = { npm_config_offline: "true", npm_config_logs_dir: "/tmp/.npm-logs" };
  const scratch: string[] = [];
  if (existsSync(join(dir, "npm"))) {
    managers.push("npm");
    env.npm_config_cache = join(dir, "npm");
  }
  if (existsSync(join(dir, "pnpm-store", "v10"))) {
    const projects = join(dir, "pnpm-store", "v10", "projects");
    if (lstatSync(projects, { throwIfNoEntry: false })?.isDirectory()) {
      managers.push("pnpm");
      env.npm_config_store_dir = join(dir, "pnpm-store");
      scratch.push(projects);
    } else {
      problems.push(`pnpm store ${join(dir, "pnpm-store", "v10")} needs an empty projects/ directory (pnpm writes its project registry there; the sandbox covers it with a private tmpfs)`);
    }
  }
  if (existsSync(join(dir, "yarn"))) {
    managers.push("yarn");
    Object.assign(env, { YARN_CACHE_FOLDER: join(dir, "yarn"), YARN_ENABLE_OFFLINE_MODE: "1" });
  }
  if (!managers.length) problems.push(`dependency cache ${dir} holds none of npm/, pnpm-store/v10/ or yarn/ (prepare it with scripts/fusion-prepare-dependency-cache.mjs)`);
  let manifest: DependencyCacheManifest | undefined;
  const manifestPath = join(dir, DEPENDENCY_CACHE_MANIFEST);
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as DependencyCacheManifest;
      if (parsed?.version === 1 && Array.isArray(parsed.lockfiles)) manifest = parsed;
      else problems.push(`${manifestPath} is not a version 1 manifest`);
    } catch {
      problems.push(`${manifestPath} is not valid JSON`);
    }
  }
  if (!managers.length) return { problems };
  return { cache: { dir, managers, env, scratch, ...(manifest ? { manifest } : {}) }, problems };
}

/** The approved runtime extended with the read-only cache, its offline settings and pnpm's private registry tmpfs. */
export function withDependencyCache(runtime: SandboxRuntime, cache: DependencyCache): SandboxRuntime {
  return { ...runtime, dirs: [...runtime.dirs, cache.dir], env: { ...runtime.env, ...cache.env }, scratch: [...(runtime.scratch ?? []), ...cache.scratch] };
}

/** The repository's JavaScript lockfile, if any (first match in LOCKFILES order). */
export function findLockfile(files: readonly string[]): { name: keyof typeof LOCKFILES; manager: PackageManager } | undefined {
  for (const name of Object.keys(LOCKFILES) as Array<keyof typeof LOCKFILES>) if (files.includes(name)) return { name, manager: LOCKFILES[name] };
  return undefined;
}

export async function lockfileDigest(repoDir: string, name: string): Promise<string> {
  return createHash("sha256").update(await readFile(join(repoDir, name))).digest("hex");
}

/** Whether the cache manifest records this exact lockfile (prepared and verified offline). */
export function cacheCovers(cache: DependencyCache, name: string, sha256: string): boolean {
  return Boolean(cache.manifest?.lockfiles.some((entry) => entry.name === name && entry.sha256 === sha256));
}

const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

/** The cache must stay apart from everything a candidate can write: nested either way, a writable binding would shadow the read-only cache or expose it to writes. */
export function cacheOverlaps(cache: DependencyCache, dirs: ReadonlyArray<string | undefined>): string | undefined {
  return dirs.find((dir) => dir && (within(cache.dir, resolve(dir)) || within(resolve(dir), cache.dir)));
}
