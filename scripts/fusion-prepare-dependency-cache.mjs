#!/usr/bin/env node
/**
 * FNXC:AutonomousRunDependencies 2026-12-22-10:58:
 * P-08 preparation half of the offline dependency workflow (the run half is packages/engine/src/autonomous-run/dependency-cache.ts).
 * Runs on a trusted host WITH registry access, never inside a run, and never executes repository code:
 * - only package.json, the lockfile and pnpm-workspace.yaml are copied to a private staging directory (never .npmrc, which can hold tokens, and never sources);
 * - packages are fetched lockfile-exact with lifecycle scripts disabled (`npm ci --ignore-scripts`, `pnpm fetch --ignore-scripts`); yarn.lock is refused (runs do not support yarn offline installs, see dependencyPreflight);
 * - the cache is then proven by a second install from a fresh staging copy with the network turned off (offline mode), exactly as a run will install;
 * - the lockfile digest is recorded in fusion-dependency-cache.json so runs and operators can see which lockfiles the cache covers.
 *
 * FNXC:AutonomousRunDependencies 2026-12-22-23:54:
 * `pnpm fetch` runs dependency lifecycle scripts (for packages allowed by `onlyBuiltDependencies`) unless told not to, so this trusted, networked step executed third-party code on the host.
 * It now passes `--ignore-scripts` like every other fetch; builds happen only inside the sandboxed run.
 * Usage: node scripts/fusion-prepare-dependency-cache.mjs --repo <dir> --cache <dir> [--registry <url>]
 * Then: fn run --dependency-cache <cache> ... (bind it read-only; a run never writes to it).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const LOCKFILES = { "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn" };
const MANIFEST = "fusion-dependency-cache.json";
const COPIED = ["package.json", "pnpm-workspace.yaml"];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!["--repo", "--cache", "--registry"].includes(key) || argv[i + 1] === undefined) throw new Error(`usage: --repo <dir> --cache <dir> [--registry <url>] (unexpected ${key})`);
    out[key.slice(2)] = argv[(i += 1)];
  }
  if (!out.repo || !out.cache) throw new Error("usage: --repo <dir> --cache <dir> [--registry <url>]");
  if (!isAbsolute(out.cache)) out.cache = resolve(out.cache);
  return out;
}

function stage(repo, lockfile) {
  const dir = mkdtempSync(join(tmpdir(), "fusion-dep-prepare-"));
  for (const name of [...COPIED, lockfile]) if (existsSync(join(repo, name))) copyFileSync(join(repo, name), join(dir, name));
  return dir;
}

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status ?? result.signal}):\n${`${result.stdout ?? ""}${result.stderr ?? ""}`.slice(-4000)}`);
  }
}

/** Remove pnpm's per-project registry links left by the verification install, keeping the (required) empty directory. */
function clearPnpmProjects(cache) {
  const projects = join(cache, "pnpm-store", "v10", "projects");
  mkdirSync(projects, { recursive: true });
  for (const entry of readdirSync(projects)) rmSync(join(projects, entry), { recursive: true, force: true });
}

export function prepare({ repo, cache, registry }) {
  const files = readdirSync(repo);
  const lockfile = Object.keys(LOCKFILES).find((name) => files.includes(name));
  if (!lockfile) throw new Error(`${repo} has no package-lock.json, npm-shrinkwrap.json, pnpm-lock.yaml or yarn.lock; an offline cache needs a lockfile to be reproducible`);
  const manager = LOCKFILES[lockfile];
  if (manager === "yarn") throw new Error(`${repo} uses yarn.lock; offline sandbox installs support npm and pnpm only (Yarn classic fails a cache miss with EROFS on the read-only cache instead of an offline error). Commit package-lock.json or pnpm-lock.yaml.`);
  mkdirSync(cache, { recursive: true });
  const env = { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_manage_package_manager_versions: "false", COREPACK_ENABLE_STRICT: "0", ...(registry ? { npm_config_registry: registry } : {}) };
  const offline = { ...env, npm_config_offline: "true" };
  const fetchDir = stage(repo, lockfile);
  const verifyDir = stage(repo, lockfile);
  try {
    if (manager === "npm") {
      run("npm", ["ci", "--ignore-scripts", "--cache", join(cache, "npm")], fetchDir, env);
      run("npm", ["ci", "--ignore-scripts", "--offline", "--cache", join(cache, "npm")], verifyDir, offline);
    } else if (manager === "pnpm") {
      run("pnpm", ["fetch", "--ignore-scripts", "--store-dir", join(cache, "pnpm-store")], fetchDir, env);
      clearPnpmProjects(cache);
      run("pnpm", ["install", "--frozen-lockfile", "--offline", "--ignore-scripts", "--store-dir", join(cache, "pnpm-store")], verifyDir, offline);
      clearPnpmProjects(cache);
    }
  } finally {
    rmSync(fetchDir, { recursive: true, force: true });
    rmSync(verifyDir, { recursive: true, force: true });
  }
  const sha256 = createHash("sha256").update(readFileSync(join(repo, lockfile))).digest("hex");
  const manifestPath = join(cache, MANIFEST);
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { version: 1, lockfiles: [] };
  manifest.lockfiles = manifest.lockfiles.filter((entry) => !(entry.name === lockfile && entry.sha256 === sha256));
  manifest.lockfiles.push({ name: lockfile, sha256, manager, preparedAt: new Date().toISOString() });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { lockfile, manager, sha256 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = prepare({ repo: resolve(args.repo), cache: args.cache, registry: args.registry });
    process.stdout.write(`prepared ${result.manager} cache for ${result.lockfile} (sha256 ${result.sha256}) in ${args.cache}; verified by an offline install\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
