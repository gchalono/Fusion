/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:16:
 * Requirement (operator, 2026-12-21): every `fn run` records a machine-readable provenance manifest, and a preflight fails explicitly when the CLI or engine resolves Fusion packages from an unintended checkout or worktree.
 * The manifest records:
 * - engine and CLI versions and commits;
 * - executable and module-resolution paths;
 * - checkout and worktree identity, including dirty state;
 * - lockfile and dependency fingerprints;
 * - runtime and package-manager versions;
 * - provider, model and reasoning configuration;
 * - target repository and starting commit;
 * - task hash, run and parent run IDs;
 * - configuration and verification fingerprints.
 * It never records credentials: no environment variable values, and repository URLs are stripped of userinfo.
 * Observed failure: a worktree's `packages/cli/node_modules/@fusion/engine` resolved to another checkout, so CLI typechecks and tests silently ran against the wrong engine; the CLI bundle (`@fusion/*` inlined via noExternal) would have shipped that engine too.
 * A bundled engine cannot see where it came from at runtime (import.meta.url is the bundle), so the CLI build stamps the engine's real source path, commit and dirty state into this module (see packages/cli/build/engine-build-stamp.ts).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./workspace.js";

/** JSON text of the build stamp, substituted for the placeholder by the CLI build; the placeholder means "not bundled". */
const ENGINE_BUILD_STAMP_TEXT: string = "__FUSION_ENGINE_BUILD_STAMP__";

export interface EngineBuildStamp {
  /** Real path of this module's source file when the bundle was built. */
  engineSourceFile: string;
  engineVersion?: string;
  engineCommit?: string;
  engineDirty?: boolean;
  /** Git tree hashes of the bundled source directories at the build commit (e.g. {"packages": <tree>}); the stale-build check compares these, not the whole-repository commit. */
  sourceTrees?: Record<string, string>;
  builtAt: string;
}

export function engineBuildStamp(stampText = ENGINE_BUILD_STAMP_TEXT): EngineBuildStamp | undefined {
  if (stampText.startsWith("__FUSION_")) return undefined;
  return JSON.parse(stampText) as EngineBuildStamp;
}

/** Where the engine code executing now came from: the build stamp when bundled, else this module's own file. */
export function engineSourceFile(stamp = engineBuildStamp()): { file: string; bundled: boolean } {
  return stamp ? { file: stamp.engineSourceFile, bundled: true } : { file: fileURLToPath(import.meta.url), bundled: false };
}

export interface CheckoutIdentity {
  /** Working tree root. */
  root: string;
  /** True for a linked worktree (`.git` is a file pointing into another repository's git directory). */
  worktree: boolean;
  gitDir: string;
  /** Shared git directory; equal for every worktree of the same repository. */
  commonDir: string;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The git checkout (main or linked worktree) containing `start`, read from the filesystem without running git. */
export function findCheckout(start: string): CheckoutIdentity | undefined {
  let dir = real(start);
  if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
  for (;;) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      if (statSync(dotGit).isDirectory()) return { root: dir, worktree: false, gitDir: dotGit, commonDir: dotGit };
      const match = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m);
      if (match) {
        const gitDir = resolve(dir, match[1]!.trim());
        const commonFile = join(gitDir, "commondir");
        const commonDir = existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
        return { root: dir, worktree: real(commonDir) !== real(gitDir), gitDir, commonDir: real(commonDir) };
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Nearest directory at or above `start` whose package.json has the given name. */
export function findPackageDir(start: string, name: string): string | undefined {
  let dir = real(start);
  if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, "utf8")).name === name) return dir;
      } catch {
        // unreadable manifest: keep walking
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** An installed package's directory, found the way Node resolves bare specifiers: node_modules at each ancestor of `start`. */
export function findInstalledPackage(start: string, name: string): { dir: string; version?: string } | undefined {
  let dir = real(start);
  for (;;) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) {
      let version: string | undefined;
      try {
        version = JSON.parse(readFileSync(candidate, "utf8")).version;
      } catch {
        version = undefined;
      }
      return { dir: real(dirname(candidate)), version };
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Workspace packages whose resolution must stay inside the CLI's own checkout. */
export const FUSION_WORKSPACE_PACKAGES = ["@fusion/engine", "@fusion/core"] as const;

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-07:24:
 * The checkout a CLI package directory is the source of: only `<root>/packages/cli` of a git checkout whose `packages/engine` is `@fusion/engine`.
 * An installed CLI (node_modules/@runfusion/fusion) inside a user's own git project is not a Fusion source checkout; policing it against the user's repository refused every installed run (independent review, 2026-12-21).
 */
export function fusionSourceCheckout(cliPackageDir: string): CheckoutIdentity | undefined {
  const checkout = findCheckout(cliPackageDir);
  if (!checkout || real(cliPackageDir) !== real(join(checkout.root, "packages", "cli"))) return undefined;
  try {
    return JSON.parse(readFileSync(join(checkout.root, "packages", "engine", "package.json"), "utf8")).name === "@fusion/engine" ? checkout : undefined;
  } catch {
    return undefined;
  }
}

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:16:
 * Preflight: when the CLI runs from a Fusion source checkout, the engine it executes and the `@fusion/*` packages it resolves must come from that same checkout (or worktree).
 * An installed CLI has nothing to compare against and passes; its stamp is still recorded.
 */
export function checkFusionResolution(input: { cliPackageDir: string; engineSourceFile: string; packages?: readonly string[] }): { checkout?: CheckoutIdentity; problems: string[] } {
  const checkout = fusionSourceCheckout(input.cliPackageDir);
  if (!checkout) return { problems: [] };
  const problems: string[] = [];
  const engineFile = real(input.engineSourceFile);
  if (!inside(engineFile, checkout.root)) {
    const engineCheckout = findCheckout(engineFile);
    problems.push(`the engine executing this command comes from ${engineFile} (checkout ${engineCheckout?.root ?? "none"}), not from this CLI's checkout ${checkout.root}`);
  }
  for (const name of input.packages ?? FUSION_WORKSPACE_PACKAGES) {
    const link = join(input.cliPackageDir, "node_modules", name);
    if (!existsSync(link)) continue;
    const target = real(link);
    if (!inside(target, checkout.root)) problems.push(`${name} resolves to ${target}, outside this CLI's checkout ${checkout.root}`);
  }
  return { checkout, problems };
}

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-07:24:
 * A bundle whose stamped source trees differ from the checkout's HEAD runs code that is not in that checkout (a stale `pnpm build`): refused, remedy rebuild.
 * Trees, not commits, are compared so a docs-only commit does not count as stale (independent review, 2026-12-21). Uncommitted edits are recorded as dirty, not refused.
 * Stamps without source trees fall back to comparing the build commit with HEAD.
 */
export async function checkStaleBuild(checkoutRoot: string, stamp: EngineBuildStamp): Promise<string[]> {
  const trees = stamp.sourceTrees;
  if (trees && Object.keys(trees).length) {
    const stale: string[] = [];
    for (const [path, tree] of Object.entries(trees)) {
      const now = await git(checkoutRoot, ["rev-parse", `HEAD:${path}`], 15_000).catch(() => undefined);
      if (now?.exitCode !== 0 || now.output.trim() !== tree) stale.push(path);
    }
    return stale.length ? [`the CLI bundle was built from different ${stale.join(", ")} sources than this checkout's HEAD (build commit ${stamp.engineCommit ?? "unknown"}); rebuild the CLI (pnpm build) before running`] : [];
  }
  // FNXC:AutonomousRunProvenance 2026-12-22-01:36: A missing Git result must not certify the stamped CLI.
  if (!stamp.engineCommit) return ["missing build commit for Fusion source checkout, rebuild the CLI with Git available"];
  const head = await git(checkoutRoot, ["rev-parse", "--verify", "HEAD^{commit}"], 15_000).catch(() => undefined);
  if (head?.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(head.output.trim())) {
    return ["cannot verify Fusion checkout HEAD, check Git availability, ownership and worktree metadata"];
  }
  if (head.output.trim() === stamp.engineCommit) return [];
  return [`the CLI bundle was built from engine commit ${stamp.engineCommit} but this checkout is at ${head.output.trim()}; rebuild the CLI (pnpm build) before running`];
}

/** Every reason to refuse running: foreign resolution first, then a stale bundle (only meaningful once resolution is local). */
export async function fusionPreflight(input: { cliPackageDir: string; stamp?: EngineBuildStamp }): Promise<string[]> {
  const source = engineSourceFile(input.stamp);
  const { checkout, problems } = checkFusionResolution({ cliPackageDir: input.cliPackageDir, engineSourceFile: source.file });
  if (problems.length || !checkout || !input.stamp) return problems;
  return checkStaleBuild(checkout.root, input.stamp);
}

export class FusionResolutionError extends Error {
  constructor(readonly problems: string[]) {
    super(`refusing to run: Fusion packages resolve from an unintended checkout.\n${problems.map((p) => `- ${p}`).join("\n")}\nRelink this worktree's node_modules to its own packages (or reinstall) and rebuild the CLI.`);
    this.name = "FusionResolutionError";
  }
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function fileSha256(path: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
}

/** Deterministic JSON (sorted keys) for fingerprints. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** A repository location without credentials: userinfo, query string and fragment are removed from URLs. */
export function sanitizeRepo(repo: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(repo)) return repo;
  return repo.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1").replace(/[?#].*$/, "");
}

export interface InvokerIdentity {
  name: string;
  version?: string;
  /** Executable entry actually run (e.g. dist/bin.js), symlinks resolved. */
  entry?: string;
  packageDir?: string;
}

export interface CheckoutState extends CheckoutIdentity {
  head?: string;
  branch?: string;
  dirty?: boolean;
  dirtyEntries?: number;
}

export interface ProvenanceManifest {
  schemaVersion: 1;
  recordedAt: string;
  runId: string;
  parentRunId?: string;
  /** Present on resumed attempts: the attempt number (1 = first start). */
  attempt: number;
  fusion: {
    invoker?: InvokerIdentity;
    engine: { version?: string; sourceFile: string; bundled: boolean; buildCommit?: string; buildDirty?: boolean; sourceTrees?: Record<string, string>; builtAt?: string; packageLinks: Record<string, string> };
    checkout?: CheckoutState;
    /** True when the executing bundle was built from a different commit (or a dirty tree) than the checkout's current HEAD. */
    buildDiffersFromCheckout?: boolean;
    lockfileSha256?: string;
    resolutionProblems: string[];
  };
  runtime: { node: string; execPath: string; platform: string; arch: string; packageManagerDeclared?: string; packageManagerInvoked?: string; dependencies: Record<string, { version?: string; dir: string }> };
  /** `reasoning` is the policy the run actually applies (a resumed run keeps its original one, whatever the new flags say). */
  model: { models: Record<string, string | undefined>; reasoning?: unknown; pricing?: unknown; maxCostUsd?: number };
  target: { repo: string; baseBranch?: string; baseCommit?: string; candidateCommit?: string; branch?: string };
  task: { sha256: string; bytes: number };
  fingerprints: { config: string; verification: string };
  config: Record<string, unknown>;
}

export interface ProvenanceInput {
  runId: string;
  parentRunId?: string;
  attempt: number;
  task: string;
  repo: string;
  baseBranch?: string;
  baseCommit?: string;
  invoker?: InvokerIdentity;
  models: Record<string, string | undefined>;
  /** Effective reasoning policy (mode, ladder, rung). */
  reasoning?: unknown;
  pricing?: unknown;
  maxCostUsd?: number;
  verifyCommand?: string;
  installCommand?: string;
  /** Effective, secret-free run configuration (flags and limits). */
  config: Record<string, unknown>;
  /** Test seam: replaces the build stamp. */
  stamp?: EngineBuildStamp | null;
}

const PI_PACKAGES = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"];

async function checkoutState(identity: CheckoutIdentity): Promise<CheckoutState> {
  const head = await git(identity.root, ["rev-parse", "--verify", "HEAD^{commit}"], 15_000).catch(() => undefined);
  const branch = await git(identity.root, ["rev-parse", "--abbrev-ref", "HEAD"], 15_000).catch(() => undefined);
  const status = await git(identity.root, ["status", "--porcelain", "--untracked-files=normal"], 30_000).catch(() => undefined);
  const entries = status?.exitCode === 0 ? status.output.split("\n").filter((l) => l.trim()).length : undefined;
  return {
    ...identity,
    ...(head?.exitCode === 0 && /^[0-9a-f]{40}$/.test(head.output.trim()) ? { head: head.output.trim() } : {}),
    ...(branch?.exitCode === 0 ? { branch: branch.output.trim() } : {}),
    ...(entries !== undefined ? { dirty: entries > 0, dirtyEntries: entries } : {}),
  };
}

export async function collectProvenance(input: ProvenanceInput): Promise<ProvenanceManifest> {
  const stamp = input.stamp === null ? undefined : input.stamp ?? engineBuildStamp();
  const source = engineSourceFile(stamp);
  const engineDir = source.bundled ? undefined : findPackageDir(source.file, "@fusion/engine");
  const engineVersion = stamp?.engineVersion ?? (engineDir ? (JSON.parse(readFileSync(join(engineDir, "package.json"), "utf8")).version as string) : undefined);
  const anchor = input.invoker?.packageDir ?? engineDir ?? dirname(source.file);
  const identity = findCheckout(anchor);
  const checkout = identity ? await checkoutState(identity) : undefined;
  const resolutionProblems = input.invoker?.packageDir ? await fusionPreflight({ cliPackageDir: input.invoker.packageDir, stamp }) : [];
  const packageLinks: Record<string, string> = {};
  if (input.invoker?.packageDir) {
    for (const name of FUSION_WORKSPACE_PACKAGES) {
      const link = join(input.invoker.packageDir, "node_modules", name);
      if (existsSync(link)) packageLinks[name] = real(link);
    }
  }
  const dependencies: ProvenanceManifest["runtime"]["dependencies"] = {};
  for (const name of PI_PACKAGES) {
    const found = findInstalledPackage(engineDir ?? anchor, name);
    if (found) dependencies[name] = found;
  }
  let packageManagerDeclared: string | undefined;
  if (checkout) {
    try {
      packageManagerDeclared = JSON.parse(readFileSync(join(checkout.root, "package.json"), "utf8")).packageManager;
    } catch {
      packageManagerDeclared = undefined;
    }
  }
  const buildCommit = stamp?.engineCommit;
  return {
    schemaVersion: 1,
    recordedAt: new Date().toISOString(),
    runId: input.runId,
    ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    attempt: input.attempt,
    fusion: {
      ...(input.invoker ? { invoker: input.invoker } : {}),
      engine: { version: engineVersion, sourceFile: real(source.file), bundled: source.bundled, ...(stamp ? { buildCommit, buildDirty: stamp.engineDirty, sourceTrees: stamp.sourceTrees, builtAt: stamp.builtAt } : {}), packageLinks },
      ...(checkout ? { checkout } : {}),
      ...(stamp && checkout?.head ? { buildDiffersFromCheckout: buildCommit !== checkout.head || stamp.engineDirty === true } : {}),
      ...(checkout ? { lockfileSha256: fileSha256(join(checkout.root, "pnpm-lock.yaml")) } : {}),
      resolutionProblems,
    },
    runtime: {
      node: process.version,
      execPath: process.execPath,
      platform: process.platform,
      arch: process.arch,
      ...(packageManagerDeclared ? { packageManagerDeclared } : {}),
      ...(process.env.npm_config_user_agent ? { packageManagerInvoked: process.env.npm_config_user_agent.split(" ")[0] } : {}),
      dependencies,
    },
    model: { models: input.models, reasoning: input.reasoning, pricing: input.pricing, maxCostUsd: input.maxCostUsd },
    target: { repo: sanitizeRepo(input.repo), baseBranch: input.baseBranch, baseCommit: input.baseCommit?.toLowerCase() },
    task: { sha256: sha256(input.task), bytes: Buffer.byteLength(input.task) },
    fingerprints: { config: sha256(canonicalJson(input.config)), verification: sha256(canonicalJson({ verify: input.verifyCommand ?? null, install: input.installCommand ?? null })) },
    config: input.config,
  };
}

/** The engine revision to cite in commit trailers and reports: the build commit when bundled, else the checkout HEAD; `-dirty` when it had uncommitted changes. */
export function engineRevision(manifest: ProvenanceManifest): string {
  const { engine, checkout } = manifest.fusion;
  const commit = engine.bundled ? engine.buildCommit : checkout?.head;
  const dirty = engine.bundled ? engine.buildDirty : checkout?.dirty;
  return commit ? `${commit}${dirty ? "-dirty" : ""}` : "unknown";
}

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:16:
 * Machine-readable git trailers on Fusion-authored commits identify the run, task and engine instead of relying on the commit author identity (which is whatever the host's git config says).
 */
export function commitTrailers(manifest: ProvenanceManifest): string {
  const lines = [
    `Fusion-Run-ID: ${manifest.runId}`,
    ...(manifest.parentRunId ? [`Fusion-Parent-Run-ID: ${manifest.parentRunId}`] : []),
    `Fusion-Task-SHA256: ${manifest.task.sha256}`,
    `Fusion-Engine-Version: ${manifest.fusion.engine.version ?? "unknown"}`,
    `Fusion-Engine-Commit: ${engineRevision(manifest)}`,
    `Fusion-Config-SHA256: ${manifest.fingerprints.config}`,
    "Fusion-Authored-By: fn-run",
  ];
  return lines.join("\n");
}
