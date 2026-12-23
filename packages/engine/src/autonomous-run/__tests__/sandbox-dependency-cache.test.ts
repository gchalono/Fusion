/**
 * FNXC:AutonomousRunDependencies 2026-12-22-10:58:
 * P-08 (FA-2): sandboxed installs have no network, so a lockfile-based JavaScript repository could never install and the run ended after planning spend.
 * Operator requirement: a reproducible dependency preparation and offline installation workflow for ordinary lockfile-based repositories, without granting candidate code network access.
 * These tests drive the whole workflow against a synthetic loopback registry (no outside network, no paid inference):
 * - scripts/fusion-prepare-dependency-cache.mjs fetches lockfile-exact with scripts disabled and proves the cache offline;
 * - an npm and a pnpm repository then install inside the no-network sandbox from the read-only cache and their dependency loads;
 * - a dependency the cache lacks fails with the package manager's offline error, the sandbox cannot write the cache, and the cache is byte-identical afterwards;
 * - without the cache the same install fails (the control), and unsafe caches are refused before any command runs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { detectSandbox, runSandboxed, sandboxEnv, sandboxOperations, type SandboxSpec } from "../sandbox.js";
import { prepareNodeRuntime, type SandboxRuntime } from "../runtimes.js";
import { cacheCovers, cacheOverlaps, dependencyPreflight, findLockfile, loadDependencyCache, lockfileDigest, withDependencyCache } from "../dependency-cache.js";
import { detectCommands } from "../inspect.js";

const PREPARE = resolve(import.meta.dirname, "../../../../../scripts/fusion-prepare-dependency-cache.mjs");
const host = await detectSandbox();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const scratch = (prefix = "fusion-depcache-") => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Run a trusted host-side command (fixture building and cache preparation only; never repository code). */
function exec(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });
}

/** Content digest of a directory tree (paths, modes and bytes; symlink targets for links). */
function treeDigest(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = statSync(path, { throwIfNoEntry: false });
      hash.update(`${relative(root, path)}\0${st?.mode ?? "dangling"}\0`);
      if (st?.isDirectory()) walk(path);
      else if (st?.isFile()) hash.update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest("hex");
}

// Synthetic registry: two tiny packages, served on loopback only.
let registry: Server;
let registryUrl = "";
let runtimeDir = "";
let runtime: SandboxRuntime;
let hostEnv: NodeJS.ProcessEnv;
const packuments = new Map<string, object>();
const tarballs = new Map<string, Buffer>();
/** A package with a binding.gyp and no install script: npm and pnpm run `node-gyp rebuild` for it. */
const NATIVE = "fusion-fixture-native";
const LIFECYCLE_MARKER = () => join(runtimeDir, "lifecycle-ran-outside-sandbox");

beforeAll(async () => {
  runtimeDir = realpathSync(mkdtempSync(join(tmpdir(), "fusion-depcache-rt-")));
  const prepared = await prepareNodeRuntime({ dir: runtimeDir });
  runtime = prepared.runtime!;
  hostEnv = { PATH: `${runtime.bin}:/usr/bin:/bin`, HOME: runtimeDir, npm_config_cache: join(runtimeDir, "host-npm-cache"), npm_config_update_notifier: "false", npm_config_manage_package_manager_versions: "false", npm_config_store_dir: join(runtimeDir, "host-pnpm-store") };
  registry = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]!.slice(1));
    const body = tarballs.get(path) ?? (packuments.has(path) ? Buffer.from(JSON.stringify(packuments.get(path))) : undefined);
    if (!body) return void res.writeHead(404).end("{}");
    res.writeHead(200, { "content-type": tarballs.has(path) ? "application/octet-stream" : "application/json" }).end(body);
  });
  await new Promise<void>((ready) => registry.listen(0, "127.0.0.1", ready));
  registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}/`;
  for (const name of ["fusion-fixture-a", "fusion-fixture-b", NATIVE]) {
    const src = join(runtimeDir, "src", name);
    mkdirSync(src, { recursive: true });
    // The native fixture's postinstall records any lifecycle run outside the sandbox (inside it the marker path is read-only and the write is ignored).
    const scripts = name === NATIVE ? { postinstall: `node -e "try{require('fs').appendFileSync('${LIFECYCLE_MARKER()}','ran')}catch{}"` } : undefined;
    writeFileSync(join(src, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js", ...(scripts ? { scripts } : {}) }));
    writeFileSync(join(src, "index.js"), name === NATIVE
      ? `module.exports = "node-gyp configured: " + require("fs").existsSync(__dirname + "/build/config.gypi");\n`
      : `module.exports = ${JSON.stringify(`${name} loaded`)};\n`);
    // A compile-free target: node-gyp still needs the Node headers (common.gypi) to configure, so this isolates header resolution from the sandbox's compiler exposure.
    if (name === NATIVE) writeFileSync(join(src, "binding.gyp"), JSON.stringify({ targets: [{ target_name: "addon", type: "none" }] }));
    const packed = await exec("npm", ["pack", "--pack-destination", src], src, hostEnv);
    expect(packed.code, packed.output).toBe(0);
    const tgz = readFileSync(join(src, `${name}-1.0.0.tgz`));
    const file = `${name}/-/${name}-1.0.0.tgz`;
    tarballs.set(file, tgz);
    packuments.set(name, {
      name, "dist-tags": { latest: "1.0.0" },
      versions: { "1.0.0": { name, version: "1.0.0", main: "index.js", dist: { tarball: `${registryUrl}${file}`, shasum: createHash("sha1").update(tgz).digest("hex"), integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` } } },
    });
  }
}, 120_000);

afterAll(async () => {
  await new Promise<void>((done) => registry.close(() => done()));
  rmSync(runtimeDir, { recursive: true, force: true });
});

/** A repository depending on fusion-fixture-a, with a lockfile generated against the loopback registry. */
async function fixtureRepo(manager: "npm" | "pnpm", deps: string[] = ["fusion-fixture-a"]): Promise<string> {
  const repo = scratch("fusion-depcache-repo-");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture-app", version: "0.0.0", private: true, dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])), ...(deps.includes(NATIVE) ? { pnpm: { onlyBuiltDependencies: [NATIVE] } } : {}) }));
  writeFileSync(join(repo, ".npmrc"), "//registry.example.invalid/:_authToken=must-never-be-copied\n");
  const args = manager === "npm" ? ["install", "--package-lock-only", "--ignore-scripts", "--registry", registryUrl] : ["install", "--lockfile-only", "--ignore-scripts", "--registry", registryUrl];
  const made = await exec(manager, args, repo, hostEnv);
  expect(made.code, made.output).toBe(0);
  return repo;
}

async function prepareCache(repo: string, cache: string) {
  return exec(process.execPath, [PREPARE, "--repo", repo, "--cache", cache, "--registry", registryUrl], repo, hostEnv);
}

const install = (work: string, command: string, rt?: SandboxRuntime) =>
  runSandboxed(host, command, { cwd: work, writable: [work], ...(rt ? { runtime: rt } : {}) } satisfies SandboxSpec, { timeoutMs: 120_000, maxOutputChars: 8000, env: sandboxEnv({}, "/tmp") });

describe("loadDependencyCache (no sandbox needed)", () => {
  it("refuses relative, missing, empty and incomplete caches with actionable reasons", async () => {
    expect((await loadDependencyCache("relative/cache")).problems.join()).toMatch(/absolute/);
    expect((await loadDependencyCache("/nonexistent/fusion-cache")).problems.join()).toMatch(/does not exist/);
    const empty = scratch();
    const none = await loadDependencyCache(empty);
    expect(none.cache).toBeUndefined();
    expect(none.problems.join()).toMatch(/fusion-prepare-dependency-cache/);
    mkdirSync(join(empty, "pnpm-store", "v10"), { recursive: true });
    const noProjects = await loadDependencyCache(empty);
    expect(noProjects.cache).toBeUndefined();
    expect(noProjects.problems.join()).toMatch(/projects/);
    for (const bad of ["/", "/etc", "/proc"]) expect((await loadDependencyCache(bad)).cache).toBeUndefined();
  });

  it("forces offline installs from the cache and refuses a cache nested with a writable directory", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "npm"));
    mkdirSync(join(dir, "pnpm-store", "v10", "projects"), { recursive: true });
    const { cache, problems } = await loadDependencyCache(dir);
    expect(problems).toEqual([]);
    expect(cache!.managers).toEqual(["npm", "pnpm"]);
    expect(cache!.env).toMatchObject({ npm_config_offline: "true", npm_config_cache: join(dir, "npm"), npm_config_store_dir: join(dir, "pnpm-store") });
    expect(cache!.scratch).toEqual([join(dir, "pnpm-store", "v10", "projects")]);
    const merged = withDependencyCache(runtime, cache!);
    expect(merged.dirs).toContain(dir);
    const work = scratch();
    expect(sandboxOperations({ cwd: work, writable: [work], runtime: merged })).toEqual(expect.arrayContaining([["r", dir], ["t", join(dir, "pnpm-store", "v10", "projects")]]));
    expect(cacheOverlaps(cache!, [work])).toBeUndefined();
    expect(cacheOverlaps(cache!, [join(dir, "npm")])).toBe(join(dir, "npm"));
    expect(cacheOverlaps(cache!, [tmpdir()])).toBe(tmpdir());
  });

  it("rejects runtime scratch outside the runtime's directories or not yet existing", () => {
    const work = scratch();
    expect(() => sandboxOperations({ cwd: work, writable: [work], runtime: { ...runtime, scratch: [work] } })).toThrow(/scratch/);
    expect(() => sandboxOperations({ cwd: work, writable: [work], runtime: { ...runtime, scratch: [join(runtime.bin, "missing")] } })).toThrow(/scratch/);
  });

  it("preflight refuses installs that cannot succeed offline, names the fix, and defers to an operator install command", async () => {
    const repo = scratch();
    const deps = { "package.json": JSON.stringify({ dependencies: { a: "1.0.0" } }) };
    const tools = { node: "v22.0.0", npm: "10.0.0" };
    writeFileSync(join(repo, "package-lock.json"), "{}");
    // No dependencies, or no package.json at all: nothing to check.
    expect(await dependencyPreflight({ repoDir: repo, files: ["package.json"], manifests: { "package.json": "{}" }, runtimeTools: tools })).toEqual({ notices: [] });
    expect(await dependencyPreflight({ repoDir: repo, files: ["calc.py"], manifests: {}, runtimeTools: tools })).toEqual({ notices: [] });
    // Each unsupported configuration is refused with its fix.
    expect((await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps })).refuse).toMatch(/no approved Node runtime/);
    expect((await dependencyPreflight({ repoDir: repo, files: ["package.json", "pnpm-lock.yaml"], manifests: deps, runtimeTools: tools })).refuse).toMatch(/uses pnpm .* not in the approved sandbox runtime/);
    expect((await dependencyPreflight({ repoDir: repo, files: ["package.json"], manifests: deps, runtimeTools: tools })).refuse).toMatch(/no lockfile/);
    // Yarn is unsupported for offline installs, even with yarn in the runtime and a cache: refused with its reason and the supported lockfiles.
    const yarnLock = await dependencyPreflight({ repoDir: repo, files: ["package.json", "yarn.lock"], manifests: deps, runtimeTools: { ...tools, yarn: "1.22.22" } });
    expect(yarnLock.refuse).toMatch(/yarn\.lock uses Yarn, which offline sandbox installs do not support .*EROFS.*package-lock\.json or pnpm-lock\.yaml/);
    expect((await dependencyPreflight({ repoDir: repo, files: ["package.json", "yarn.lock"], manifests: deps, runtimeTools: tools, operatorInstall: "yarn install" })).refuse).toBeUndefined();
    const noCache = await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps, runtimeTools: tools });
    expect(noCache.refuse).toMatch(/fusion-prepare-dependency-cache\.mjs .* --dependency-cache/);
    const pnpmOnly = scratch();
    mkdirSync(join(pnpmOnly, "pnpm-store", "v10", "projects"), { recursive: true });
    const { cache: pnpmCache } = await loadDependencyCache(pnpmOnly);
    expect((await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps, runtimeTools: tools, cache: pnpmCache! })).refuse).toMatch(/has no npm store/);
    // An operator install command is used as given: notice, never refusal.
    const operator = await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps, runtimeTools: tools, operatorInstall: "true" });
    expect(operator.refuse).toBeUndefined();
    expect(operator.notices.join()).toMatch(/operator install command `true` is used as given/);
    // A covering cache passes; a cache prepared for another lockfile is a notice.
    const npmCacheDir = scratch();
    mkdirSync(join(npmCacheDir, "npm"));
    writeFileSync(join(npmCacheDir, "fusion-dependency-cache.json"), JSON.stringify({ version: 1, lockfiles: [{ name: "package-lock.json", sha256: await lockfileDigest(repo, "package-lock.json"), manager: "npm", preparedAt: "x" }] }));
    const { cache: covering } = await loadDependencyCache(npmCacheDir);
    expect(await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps, runtimeTools: tools, cache: covering! })).toEqual({ notices: [] });
    writeFileSync(join(repo, "package-lock.json"), '{"changed":true}');
    const stale = await dependencyPreflight({ repoDir: repo, files: ["package.json", "package-lock.json"], manifests: deps, runtimeTools: tools, cache: covering! });
    expect(stale.refuse).toBeUndefined();
    expect(stale.notices.join()).toMatch(/not prepared for this package-lock\.json/);
  });

  it("the preparation script refuses a yarn.lock repository and names the supported lockfiles", async () => {
    const repo = scratch("fusion-depcache-repo-");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "y", version: "0.0.0", dependencies: { a: "1.0.0" } }));
    writeFileSync(join(repo, "yarn.lock"), "# yarn lockfile v1\n");
    const cache = scratch("fusion-depcache-cache-");
    const result = await exec(process.execPath, [PREPARE, "--repo", repo, "--cache", cache], repo, { PATH: "/usr/bin:/bin" });
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/npm and pnpm only/);
    expect(readdirSync(cache)).toEqual([]);
  });

  it("detects frozen, lockfile-exact install commands", () => {
    const pkg = { "package.json": JSON.stringify({ dependencies: { a: "1" } }) };
    expect(detectCommands(["package.json", "package-lock.json"], pkg).install).toBe("npm ci");
    expect(detectCommands(["package.json", "pnpm-lock.yaml"], pkg).install).toBe("pnpm install --frozen-lockfile");
    expect(detectCommands(["package.json", "yarn.lock"], pkg).install).toBe("yarn install --frozen-lockfile");
    expect(findLockfile(["package.json", "pnpm-lock.yaml"])).toEqual({ name: "pnpm-lock.yaml", manager: "pnpm" });
  });
});

describe.skipIf(host.kind === "none").each(["npm", "pnpm"] as const)(`offline dependency workflow (%s, loopback registry; host: ${host.kind}${host.reason ? `; ${host.reason}` : ""})`, (manager) => {
  const command = manager === "npm" ? "npm ci" : "pnpm install --frozen-lockfile";

  it("prepares a cache once, then installs inside the no-network sandbox from the read-only cache; the cache is unchanged", async () => {
    const repo = await fixtureRepo(manager);
    const cacheDir = scratch("fusion-depcache-cache-");
    const prepared = await prepareCache(repo, cacheDir);
    expect(prepared.code, prepared.output).toBe(0);
    const { cache, problems } = await loadDependencyCache(cacheDir);
    expect(problems).toEqual([]);
    const lock = findLockfile(readdirSync(repo))!;
    expect(cacheCovers(cache!, lock.name, await lockfileDigest(repo, lock.name))).toBe(true);
    expect(JSON.stringify(readdirSync(cacheDir, { recursive: true }))).not.toMatch(/npmrc/);
    const before = treeDigest(cacheDir);

    const work = scratch("fusion-depcache-work-");
    cpSync(repo, work, { recursive: true });
    const result = await install(work, `${command} && node -e 'console.log(require("fusion-fixture-a"))' && (touch ${cacheDir}/planted 2>&1 || echo cache-read-only) && (ls ${cacheDir}/pnpm-store/v10/projects 2>/dev/null | wc -l)`, withDependencyCache(runtime, cache!));
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).toContain("fusion-fixture-a loaded");
    expect(result.output).toContain("cache-read-only");
    expect(existsSync(join(cacheDir, "planted"))).toBe(false);
    expect(treeDigest(cacheDir)).toBe(before);
  }, 180_000);

  it("fails with the package manager's offline error for a dependency the cache does not hold, and fails without the cache (control)", async () => {
    const repo = await fixtureRepo(manager);
    const cacheDir = scratch("fusion-depcache-cache-");
    expect((await prepareCache(repo, cacheDir)).code).toBe(0);
    const { cache } = await loadDependencyCache(cacheDir);
    const before = treeDigest(cacheDir);

    const wider = await fixtureRepo(manager, ["fusion-fixture-a", "fusion-fixture-b"]);
    const work = scratch("fusion-depcache-work-");
    cpSync(wider, work, { recursive: true });
    const missing = await install(work, command, withDependencyCache(runtime, cache!));
    expect(missing.exitCode).not.toBe(0);
    expect(missing.output).toMatch(manager === "npm" ? /ENOTCACHED|offline/i : /OFFLINE|NO_OFFLINE/i);
    expect(existsSync(join(work, "node_modules", "fusion-fixture-b"))).toBe(false);
    expect(treeDigest(cacheDir)).toBe(before);

    const control = scratch("fusion-depcache-work-");
    cpSync(repo, control, { recursive: true });
    const noCache = await install(control, command, runtime);
    expect(noCache.exitCode).not.toBe(0);
    expect(existsSync(join(control, "node_modules", "fusion-fixture-a"))).toBe(false);
  }, 180_000);

  it("builds a node-gyp dependency offline against the approved runtime's Node headers instead of downloading them", async () => {
    const repo = await fixtureRepo(manager, [NATIVE]);
    const cacheDir = scratch("fusion-depcache-cache-");
    const prepared = await prepareCache(repo, cacheDir);
    expect(prepared.code, prepared.output).toBe(0);
    const { cache } = await loadDependencyCache(cacheDir);
    const work = scratch("fusion-depcache-work-");
    cpSync(repo, work, { recursive: true });
    const result = await install(work, `${command} && node -e 'console.log(require("${NATIVE}"))'`, withDependencyCache(runtime, cache!));
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).toContain("node-gyp configured: true");
    expect(result.output).not.toMatch(/nodejs\.org/);
  }, 180_000);

  it("independent preparations of one lockfile record the same digest and install byte-identical packages", async () => {
    const repo = await fixtureRepo(manager);
    const installed: string[] = [];
    const digests: string[] = [];
    for (let i = 0; i < 2; i++) {
      const cacheDir = scratch("fusion-depcache-cache-");
      expect((await prepareCache(repo, cacheDir)).code).toBe(0);
      const { cache } = await loadDependencyCache(cacheDir);
      digests.push(cache!.manifest!.lockfiles.map((l) => `${l.name}:${l.sha256}`).join());
      const work = scratch("fusion-depcache-work-");
      cpSync(repo, work, { recursive: true });
      const result = await install(work, command, withDependencyCache(runtime, cache!));
      expect(result.exitCode, result.output).toBe(0);
      installed.push(treeDigest(realpathSync(join(work, "node_modules", "fusion-fixture-a"))));
    }
    expect(digests[1]).toBe(digests[0]);
    expect(installed[1]).toBe(installed[0]);
  }, 240_000);

  it("refuses a cache whose cached package bytes were corrupted, before any install, with an explicit reason", async () => {
    const repo = await fixtureRepo(manager);
    const cacheDir = scratch("fusion-depcache-cache-");
    expect((await prepareCache(repo, cacheDir)).code).toBe(0);
    expect((await loadDependencyCache(cacheDir)).cache).toBeDefined();
    // Flip the bytes of one cached content file in place (same size), as disk corruption or tampering would.
    const content = join(cacheDir, manager === "npm" ? "npm/_cacache/content-v2" : "pnpm-store/v10/files");
    const victim = (readdirSync(content, { recursive: true }) as string[]).map((rel) => join(content, rel)).find((path) => statSync(path).isFile())!;
    writeFileSync(victim, readFileSync(victim).map((b) => b ^ 0xff));
    const loaded = await loadDependencyCache(cacheDir);
    expect(loaded.cache).toBeUndefined();
    expect(loaded.problems.join()).toMatch(/is corrupted: 1 content file\(s\) do not match the digest/);
    expect(loaded.problems.join()).toContain(relative(cacheDir, victim));
  }, 180_000);

  it("never runs dependency lifecycle scripts on the host while preparing the cache", async () => {
    rmSync(LIFECYCLE_MARKER(), { force: true });
    const repo = await fixtureRepo(manager, [NATIVE]);
    const prepared = await prepareCache(repo, scratch("fusion-depcache-cache-"));
    expect(prepared.code, prepared.output).toBe(0);
    expect(existsSync(LIFECYCLE_MARKER())).toBe(false);
  }, 180_000);
});
