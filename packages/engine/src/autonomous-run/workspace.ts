/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Repository workspace for `fn run`: clone (or copy-clone a local path) into an isolated per-run directory, create a dedicated `fusion/...` branch, and expose the git operations the pipeline needs (diff, commit, push).
 * Requirements: work on a disposable clone so the user's checkout is never mutated; support genuinely empty GitHub repositories (fresh test repos) by initializing a base branch; never force-push.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, runProcessBytes, type ByteCommandResult, type CommandResult } from "./process.js";
import { validateRepositorySpec } from "./operational-preflight.js";

export interface Workspace {
  dir: string;
  repo: string;
  baseBranch: string;
  branch: string;
  /** True when the remote had no commits; the base branch was created locally. */
  remoteWasEmpty: boolean;
  /** Commit the branch started from (the base). */
  baseCommit: string;
}

export class GitError extends Error {
  constructor(message: string, readonly result?: CommandResult) {
    super(result ? `${message}\n${result.output.trim()}` : message);
    this.name = "GitError";
  }
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-10:55:
 * The workspace's .git is writable by model-driven commands, so every controller git command disables hooks (including reference-transaction, which even update-ref runs) and fsmonitor; neither may run code in the controller's process context.
 */
// FNXC:AutonomousRunDelivery 2026-12-21-21:47: clone must not run checkout filters or template hooks before inspection.
/**
 * FNXC:AutonomousRunDelivery 2026-12-23-23:12:
 * Repository acquisition must work on hosts that reach GitHub only through an HTTPS proxy with its own CA (corporate networks, managed sandboxes).
 * The isolated checkout environment previously dropped every controller variable, so `git clone`/`fetch` failed with "Could not resolve host" behind a proxy.
 * Only the operator's network transport settings pass through (proxy endpoints and CA bundles); git config, credentials helpers and everything else stay isolated.
 */
export const CHECKOUT_NETWORK_ENV = ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE"] as const;
export function checkoutNetworkEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(CHECKOUT_NETWORK_ENV.flatMap((name) => typeof source[name] === "string" && source[name] ? [[name, source[name]!]] : []));
}
const checkoutEnv = { ...checkoutNetworkEnv(), PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh:file" };
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export async function git(dir: string, args: string[], timeoutMs = 120_000): Promise<CommandResult> {
  return runProcess("git", [...NO_HOOKS, ...args], { cwd: dir, timeoutMs, env: checkoutEnv, inheritEnv: false }, ["git", ...args].join(" "));
}

export async function gitOk(dir: string, args: string[], timeoutMs?: number): Promise<string> {
  const result = await git(dir, args, timeoutMs);
  if (result.exitCode !== 0) throw new GitError(`git ${args.join(" ")} failed`, result);
  return result.output.trim();
}

/** GitHub https URL, ssh URL, or `owner/repo` shorthand; anything else is treated as a local path or git URL. */
export function normalizeRepoSpec(spec: string): string {
  validateRepositorySpec(spec);
  const trimmed = spec.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(trimmed) && !existsSync(trimmed)) return `https://github.com/${trimmed}`;
  return trimmed;
}

/** Parse owner/repo from a GitHub remote URL, if it is one. */
export function parseGitHubRepo(url: string): { owner: string; repo: string } | undefined {
  const match = url.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? { owner: match[1]!, repo: match[2]! } : undefined;
}

/** Untracked build/cache output that must never land in an autonomous commit. */
export const GENERATED_ARTIFACTS = ["__pycache__/", "*.pyc", "*.tsbuildinfo", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", "node_modules/", ".venv/", "venv/", ".next/", ".nuxt/", ".eslintcache", ".coverage", "coverage/", ".DS_Store", ".pi/", ".fusion/"];

const IDENTITY = ["-c", "user.name=Fusion", "-c", "user.email=fusion@users.noreply.github.com"];

/** Commit with the repo's configured identity, falling back to a Fusion identity when none is configured. */
export async function commitAll(dir: string, message: string, allowEmpty = false): Promise<string> {
  await gitOk(dir, ["add", "-A"]);
  const hasName = (await git(dir, ["config", "user.name"])).exitCode === 0;
  const args = [...(hasName ? [] : IDENTITY), "commit", "-q", "-m", message, ...(allowEmpty ? ["--allow-empty"] : [])];
  await gitOk(dir, args);
  return gitOk(dir, ["rev-parse", "HEAD"]);
}

export interface PrepareWorkspaceOptions {
  repo: string;
  dir: string;
  branch: string;
  baseBranch?: string;
  /** Exact full commit ID to use as the candidate's starting point. */
  baseCommit?: string;
}

export async function prepareWorkspace(options: PrepareWorkspaceOptions): Promise<Workspace> {
  if (options.baseCommit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.baseCommit)) {
    throw new Error("base commit must be a full 40- or 64-character hexadecimal commit ID");
  }
  const repo = normalizeRepoSpec(options.repo);
  await mkdir(options.dir, { recursive: true });
  const clone = await runProcess("git", [...NO_HOOKS, "clone", "--template=", "--no-local", "--no-checkout", "--quiet", ...(options.baseBranch ? ["--branch", options.baseBranch] : []), "--", repo, options.dir], { cwd: process.cwd(), timeoutMs: 10 * 60_000, env: checkoutEnv, inheritEnv: false });
  if (clone.exitCode !== 0) throw new GitError(`could not clone ${repo}`, clone);

  const hasHead = (await git(options.dir, ["rev-parse", "--verify", "HEAD"])).exitCode === 0;
  if (!hasHead && options.baseCommit) throw new Error("an exact base commit cannot be used with an empty repository");
  let baseBranch = options.baseBranch ?? "";
  if (!hasHead) {
    // Empty remote: create the base branch with an empty root commit so the feature branch (and a PR) has something to target.
    baseBranch ||= "main";
    await gitOk(options.dir, ["checkout", "-q", "-b", baseBranch]);
    await commitAll(options.dir, "Initial commit", true);
  } else if (!baseBranch) {
    baseBranch = await gitOk(options.dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  }
  // Keep generated artifacts out of the agent's commit without touching the repo's own .gitignore (info/exclude is local-only).
  await mkdir(join(options.dir, ".git", "info"), { recursive: true });
  await appendFile(join(options.dir, ".git", "info", "exclude"), `\n# fusion run: generated artifacts\n${GENERATED_ARTIFACTS.join("\n")}\n`);
  let baseCommit = await gitOk(options.dir, ["rev-parse", "HEAD"]);
  if (options.baseCommit) {
    const requested = options.baseCommit.toLowerCase();
    let resolved = await git(options.dir, ["rev-parse", "--verify", `${requested}^{commit}`]);
    if (resolved.exitCode !== 0) {
      const fetched = await git(options.dir, ["fetch", "--no-tags", "origin", requested]);
      if (fetched.exitCode !== 0) throw new GitError(`could not acquire requested base commit ${requested}`, fetched);
      resolved = await git(options.dir, ["rev-parse", "--verify", `${requested}^{commit}`]);
    }
    if (resolved.exitCode !== 0 || resolved.output.trim() !== requested) {
      throw new GitError(`repository did not provide requested base commit ${requested}`, resolved);
    }
    baseCommit = requested;
  }
  const filtered = await filterAttributeFiles(options.dir, baseCommit);
  if (filtered.length) throw new GitError(`refusing checkout of git filter drivers in ${filtered.join(", ")}`);
  await gitOk(options.dir, ["checkout", "-q", "-f", "-b", options.branch, baseCommit]);
  return { dir: options.dir, repo, baseBranch, branch: options.branch, remoteWasEmpty: !hasHead, baseCommit };
}

/*
FNXC:AutonomousRunReview 2026-12-21-00:29:
In Assignment 4b (parse catastrophic backtracking) every revision passed the suite and the upstream held-out test, yet silently broke inputs that used to match (single-character left-aligned values, multi-space separators, a crash on custom fill); nobody could cheaply run the original code side by side.
A detached checkout of the base commit gives the coder and the reviewer an unmodified reference implementation for differential checks of behavior that must be preserved.
*/
/**
 * Create (or reuse, when it still matches) a plain checkout of the base commit at `dest`, written by the private git dir.
 * FNXC:AutonomousRunIsolation 2026-12-21-11:48: it has no .git, so no model-driven command can plant git config or hooks that a later controller check would run.
 */
export async function snapshotBase(objectsDir: string, baseCommit: string, dest: string): Promise<string> {
  if (existsSync(dest) && await treeMatchesBase(objectsDir, dest, baseCommit)) return dest;
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await withPrivateGit(objectsDir, dest, baseCommit, async (g) => {
    await g.ok(["read-tree", baseCommit]);
    await g.ok(["checkout-index", "-a", "-f"]);
  });
  return dest;
}

/** True when `dir` holds exactly the base commit's files: nothing changed, removed or added (ignored files included). */
export async function treeMatchesBase(objectsDir: string, dir: string, baseCommit: string): Promise<boolean> {
  // git never reports a top-level .git, and one there would steer any git command later run in this directory.
  if (existsSync(join(dir, ".git"))) return false;
  return withPrivateGit(objectsDir, dir, baseCommit, async (g) => {
    await stageWorkTree(g, baseCommit, true);
    const result = await g.run(["diff", "--cached", "--quiet", "--no-renames", baseCommit]);
    if (result.exitCode !== 0 && result.exitCode !== 1) throw new GitError("could not compare a checkout with the base commit", result);
    return result.exitCode === 0;
  });
}

/** The workspace's object store (content-addressed; shared with the private git dir). */
export function objectsDirOf(ws: Pick<Workspace, "dir">): string {
  return join(ws.dir, ".git", "objects");
}

/**
 * FNXC:AutonomousRunIsolation 2026-12-21-11:48:
 * Independent review of the audit fixes (blocking, confirmed): controller diffs ran `git add`/`git diff` against the workspace's own .git, which model-driven commands can write.
 * A coder-defined `filter.<x>.clean` plus a `.gitattributes` entry ran arbitrary code in the controller with its credentials, and made the reviewed and fingerprinted diff differ from the files that were verified; autocrlf/eol, working-tree-encoding, skip-worktree/assume-unchanged flags, info/exclude and core.excludesFile skewed it as well.
 * Every controller read of a working tree (workspace, base snapshots) now goes through a fresh private git dir: its own index, no repository/global/system config, attributes from the base commit only (`--attr-source`; a git without it fails closed), and fixed excludes (GENERATED_ARTIFACTS plus the tree's own .gitignore files, whose edits are themselves part of the diff).
 * Only the object store is shared with the workspace. Objects are content-addressed, so a tampered object can only make a diff fail or make delivery's fingerprint check refuse; it cannot run code.
 * Git LFS and other filter drivers are therefore not applied by the controller.
 */
export interface PrivateGit {
  run(args: string[], maxOutputChars?: number, input?: string): Promise<CommandResult>;
  ok(args: string[], options?: { input?: string }): Promise<string>;
  /** Byte-exact stdout (never UTF-8 decoded, never mixed with stderr). */
  runBytes(args: string[], maxStdoutBytes: number): Promise<ByteCommandResult>;
}

/** `indexFile` overrides the private index (used only to rewrite the workspace index without reading it). */
export async function withPrivateGit<T>(objectsDir: string, workTree: string, attrSource: string, fn: (g: PrivateGit) => Promise<T>, indexFile?: string): Promise<T> {
  const gitDir = await mkdtemp(join(tmpdir(), "fusion-private-git-"));
  const isolated = checkoutEnv;
  try {
    const init = await runProcess("git", ["init", "-q", "--bare", "--template=", gitDir], { cwd: tmpdir(), timeoutMs: 60_000, env: isolated, inheritEnv: false });
    if (init.exitCode !== 0) throw new GitError("could not create a private git dir", init);
    const exclude = join(gitDir, "fusion-exclude");
    await writeFile(exclude, `${GENERATED_ARTIFACTS.join("\n")}\n`);
    const env: NodeJS.ProcessEnv = {
      ...isolated, GIT_DIR: gitDir, GIT_WORK_TREE: workTree, GIT_INDEX_FILE: indexFile ?? join(gitDir, "index"), GIT_OBJECT_DIRECTORY: objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: "",
      GIT_AUTHOR_NAME: "Fusion", GIT_AUTHOR_EMAIL: "fusion@users.noreply.github.com", GIT_COMMITTER_NAME: "Fusion", GIT_COMMITTER_EMAIL: "fusion@users.noreply.github.com",
    };
    const options = [
      ...NO_HOOKS, "-c", `core.excludesFile=${exclude}`, "-c", "core.attributesFile=/dev/null", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false",
      "-c", "core.untrackedCache=false", "-c", "core.filemode=true", "-c", "core.symlinks=true", "-c", "core.ignorecase=false", "-c", "core.quotePath=true",
      "-c", "diff.suppressBlankEmpty=false", `--attr-source=${attrSource}`,
    ];
    const run = (args: string[], maxOutputChars = 20_000, input?: string) => runProcess("git", [...options, ...args], { cwd: workTree, env, inheritEnv: false, timeoutMs: 300_000, maxOutputChars, input }, ["git", ...args].join(" "));
    return await fn({
      run,
      runBytes: (args, maxStdoutBytes) => runProcessBytes("git", [...options, ...args], { cwd: workTree, env, inheritEnv: false, timeoutMs: 300_000, maxStdoutBytes }, ["git", ...args].join(" ")),
      ok: async (args, options) => {
        const result = await run(args, undefined, options?.input);
        if (result.exitCode !== 0) throw new GitError(`git ${args.join(" ")} failed`, result);
        return result.output.trim();
      },
    });
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-18:23:
 * Re-review of the audit fixes: the delivery clone sits in the run directory, which model-driven commands (or a process they left running) can write, and its own .git/config was honoured by the credentialed push (a planted `remote.origin.receivepack`, `credential.helper` or `url.*.insteadOf` ran code or redirected the push).
 * Every delivery git operation that matters now runs from a fresh private git dir: no repository config at all, hooks and fsmonitor off, only the delivery clone's object store (content-addressed, so it can make an operation fail but not run code).
 * The operator's global and system git config are still honoured, because push credentials normally come from there and the operator, not the run, controls them.
 * Pushes and remote reads name the repository URL recorded at preparation, never a remote name.
 */
async function withDeliveryGit<T>(deliveryDir: string, fn: (g: PrivateGit) => Promise<T>): Promise<T> {
  const gitDir = await mkdtemp(join(tmpdir(), "fusion-delivery-git-"));
  try {
    const init = await runProcess("git", ["init", "-q", "--bare", "--template=", gitDir], { cwd: tmpdir(), timeoutMs: 60_000 });
    if (init.exitCode !== 0) throw new GitError("could not create a private git dir for delivery", init);
    const env: NodeJS.ProcessEnv = { GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index"), GIT_OBJECT_DIRECTORY: join(deliveryDir, ".git", "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: "", GIT_TERMINAL_PROMPT: "0" };
    const run = (args: string[], maxOutputChars = 20_000, input?: string) => runProcess("git", [...NO_HOOKS, ...args], { cwd: tmpdir(), env, timeoutMs: 10 * 60_000, maxOutputChars, input }, ["git", ...args].join(" "));
    return await fn({
      run,
      runBytes: (args, maxStdoutBytes) => runProcessBytes("git", [...NO_HOOKS, ...args], { cwd: tmpdir(), env, timeoutMs: 10 * 60_000, maxStdoutBytes }, ["git", ...args].join(" ")),
      ok: async (args, options) => {
        const result = await run(args, undefined, options?.input);
        if (result.exitCode !== 0) throw new GitError(`git ${args.join(" ")} failed`, result);
        return result.output.trim();
      },
    });
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

/** `git commit`'s default message cleanup for -m: trailing whitespace removed, runs of blank lines collapsed, leading/trailing blank lines dropped. */
function cleanMessage(message: string): string {
  const lines = message.split("\n").map((line) => line.replace(/\s+$/, ""));
  const out: string[] = [];
  for (const line of lines) if (line || (out.length && out[out.length - 1] !== "")) out.push(line);
  while (out.length && out[out.length - 1] === "") out.pop();
  return `${out.join("\n")}\n`;
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-18:23:
 * Re-review of the audit fixes: the controller's private git applies no filter drivers, so a repository whose attributes assign one (Git LFS above all) would show every filtered file as changed and deliver full contents in place of pointers.
 * Such repositories are refused before any model runs; returns the base commit's .gitattributes files that assign a filter.
 */
export async function filterAttributeFiles(dir: string, commit: string): Promise<string[]> {
  // FNXC:AutonomousRunDelivery 2026-12-21-19:35: independent review of #33 (D1). Listing every path and reading each blob went through the 20 KB output cap, so in any real repository the root .gitattributes was cut off and nothing was refused.
  // git grep searches the base commit's attribute files directly (-a: never skip a file as binary); truncation can then only shorten a non-empty list, never empty it, and an error fails closed.
  const found = await runProcess("git", [...NO_HOOKS, "grep", "-l", "-z", "-a", "--no-textconv", "-E", "^[[:space:]]*[^#[:space:]].*[[:space:]]filter=[^[:space:]]", commit, "--", ".gitattributes", "*/.gitattributes"], { cwd: dir, timeoutMs: 10 * 60_000, env: checkoutEnv, inheritEnv: false });
  if (found.exitCode === 1 && found.output.trim() === "") return [];
  if (found.exitCode !== 0) throw new GitError(`could not check ${commit}'s .gitattributes files for filter drivers`, found);
  const hits = found.output.split("\0").map((entry) => entry.replace(/^\[\.\.\. \d+ earlier characters omitted \.\.\.\]\n/, "")).filter(Boolean).map((entry) => (entry.startsWith(`${commit}:`) ? entry.slice(commit.length + 1) : entry));
  return hits.length > 0 ? hits : ["(unreadable .gitattributes listing)"];
}

/**
 * Point the workspace's run branch at the delivered commit (its files are already identical), so the operator's local view matches what was pushed.
 * FNXC:AutonomousRunIsolation 2026-12-21-12:12: no git command here reads the workspace's config, attributes, index or working tree: objects are fetched from the controller-owned delivery clone by the private git dir into the workspace store, refs are written with update-ref/symbolic-ref (hooks disabled), and the index is rewritten from the commit by the private git dir.
 */
export async function mirrorDeliveredCommit(ws: Workspace, deliveryDir: string, commit: string): Promise<void> {
  const objectsDir = objectsDirOf(ws);
  await withPrivateGit(objectsDir, ws.dir, ws.baseCommit, async (g) => {
    // The base commit is already in the store; naming it lets the fetch send only the delivered objects.
    await g.ok(["update-ref", "refs/fusion/base", ws.baseCommit]);
    await g.ok(["fetch", "-q", "--no-tags", "--no-write-fetch-head", deliveryDir, commit]);
  });
  await gitOk(ws.dir, ["update-ref", `refs/heads/${ws.branch}`, commit]);
  await gitOk(ws.dir, ["symbolic-ref", "HEAD", `refs/heads/${ws.branch}`]);
  await withPrivateGit(objectsDir, ws.dir, ws.baseCommit, async (g) => {
    await g.ok(["read-tree", commit]);
    // Exit 1 only means some entry differs; the files were verified identical through the fingerprint already.
    await g.run(["update-index", "-q", "--refresh"]);
  }, join(ws.dir, ".git", "index"));
}

/** Index = base commit + every working-tree change (untracked files included; ignored ones too when `force`). */
async function stageWorkTree(g: PrivateGit, baseCommit: string, force = false): Promise<void> {
  await g.ok(["read-tree", baseCommit]);
  await g.ok(["add", "-A", ...(force ? ["-f"] : []), "--", "."]);
}

/** True when `path` (relative, `/`-separated) falls under one of GENERATED_ARTIFACTS. */
export function isGeneratedArtifact(path: string): boolean {
  const segments = path.replace(/\/+$/, "").split("/");
  return GENERATED_ARTIFACTS.some((pattern) => pattern.startsWith("*.")
    ? segments.at(-1)!.endsWith(pattern.slice(1))
    : segments.includes(pattern.replace(/\/$/, "")));
}

export interface IgnoredInputs {
  /** Ignored paths under GENERATED_ARTIFACTS (dependency installs, caches, bytecode). */
  generated: string[];
  /** Every other ignored path: present in the workspace, never reviewed, fingerprinted or delivered. */
  other: string[];
  /** The listing was longer than the limit; counts below are lower bounds. */
  truncated: boolean;
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-19:12:
 * Codex acceptance (F2): a file ignored by the repository's .gitignore can change without changing the approval fingerprint, because only delivered content is fingerprinted.
 * Such files are not delivered, so a workspace verification that passed only because of them proves nothing about the delivered commit. They are listed (read through the private git dir: the base's attributes, the tree's own .gitignore files and GENERATED_ARTIFACTS) so the report names them as excluded inputs, and the final gating verification runs on a clean checkout without them.
 */
export async function ignoredInputs(ws: Workspace, limit = 200): Promise<IgnoredInputs> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    const result = await g.run(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], 4 * 1024 * 1024);
    if (result.exitCode !== 0) throw new GitError("could not list ignored files", result);
    const cut = result.output.startsWith("[... ");
    const paths = result.output.split("\0").slice(cut ? 1 : 0).filter(Boolean);
    const generated = paths.filter(isGeneratedArtifact);
    const other = paths.filter((p) => !isGeneratedArtifact(p));
    return { generated: generated.slice(0, limit), other: other.slice(0, limit), truncated: cut || generated.length > limit || other.length > limit };
  });
}

/**
 * FNXC:AutonomousRunStagnation 2026-12-21-09:54:
 * The candidate diff decides approval fingerprints, stagnation detection, the reviewer's view and the committed changes.patch, so it is never tail-truncated (the default 20,000-character output cap hid every early file of a large diff).
 * MAX_DIFF_CHARS only bounds memory for pathological changes; past it the diff fails loudly instead of silently dropping content.
 */
const MAX_DIFF_CHARS = 256 * 1024 * 1024;

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-10:46:
 * Audit finding "truncated approval fingerprints" (PR19 already hashes the whole untruncated binary diff): the coder controls the workspace's .git/config and .gitattributes, so an external diff driver, a textconv filter, a prefix or rename setting could change what the diff shows without changing the files.
 * The diff is rendered with every presentation option pinned, so the same files always give the same bytes; a setting that still changes the output can only cause a refused delivery (fingerprint mismatch), never an unreviewed change.
 */
const PINNED_DIFF = ["--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--diff-algorithm=myers", "-O/dev/null"];
const PINNED_CONFIG = [...NO_HOOKS, "-c", "core.quotePath=true", "-c", "diff.suppressBlankEmpty=false"];

/**
 * FNXC:AutonomousRunApproval 2026-12-23-23:27:
 * Approval fingerprint vulnerability: every approval, review, probe-copy and delivery fingerprint hashed `git diff` output after UTF-8 decoding (with stderr merged in), so non-UTF-8 bytes all collapsed to U+FFFD and two distinct candidates could share one approval.
 * The same decoding corrupted the delivered patch, and the corrupted delivery commit still matched the lossy fingerprint.
 * Operator requirement: bind approval to the exact candidate bytes, version the format, and fail closed on any earlier approval; a fresh review is required, never a silent migration (backward-incompatible change authorized).
 * Fingerprints are now SHA-256 over the raw stdout bytes of `git diff --binary --full-index` with every presentation option pinned, written as `fp2:sha256:<hex>`.
 * Any other value, including a bare legacy hex digest, is never equal to a current fingerprint and is refused by `isCurrentApprovalFingerprint`.
 */
export const APPROVAL_FINGERPRINT_VERSION = "fp2";
const APPROVAL_FINGERPRINT_PREFIX = `${APPROVAL_FINGERPRINT_VERSION}:sha256:`;
const CURRENT_APPROVAL_FINGERPRINT = /^fp2:sha256:[0-9a-f]{64}$/;

/** Versioned approval fingerprint of exact candidate diff bytes. */
export function approvalFingerprint(patch: Buffer): string {
  return `${APPROVAL_FINGERPRINT_PREFIX}${createHash("sha256").update(patch).digest("hex")}`;
}

/** True only for a fingerprint in the current lossless format; legacy or malformed values must trigger a fresh review. */
export function isCurrentApprovalFingerprint(value: unknown): value is string {
  return typeof value === "string" && CURRENT_APPROVAL_FINGERPRINT.test(value);
}

/** Byte-exact candidate diff arguments shared by every fingerprint and delivered patch, so all of them render identically. */
const EXACT_DIFF = [...PINNED_DIFF, "--binary", "--full-index"];

function exactDiffBytes(result: ByteCommandResult, what: string): Buffer {
  if (result.exitCode !== 0 || result.overflowed) {
    throw new GitError(`${what} failed or exceeded ${MAX_DIFF_CHARS} bytes`, { command: result.command, exitCode: result.exitCode, timedOut: result.timedOut, output: result.stderr, durationMs: result.durationMs });
  }
  return result.stdout;
}

async function stagedDiffBytes(g: PrivateGit, baseCommit: string): Promise<Buffer> {
  return exactDiffBytes(await g.runBytes(["diff", "--cached", ...EXACT_DIFF, baseCommit], MAX_DIFF_CHARS), "git diff --cached");
}

async function fullDiffBytes(ws: Workspace, workTree = ws.dir): Promise<Buffer> {
  return withPrivateGit(objectsDirOf(ws), workTree, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    return stagedDiffBytes(g, ws.baseCommit);
  });
}

async function commitDiffBytes(dir: string, baseCommit: string, rev: string): Promise<Buffer> {
  const args = [...PINNED_CONFIG, "diff", ...EXACT_DIFF, baseCommit, rev];
  return exactDiffBytes(await runProcessBytes("git", args, { cwd: dir, timeoutMs: 120_000, maxStdoutBytes: MAX_DIFF_CHARS }, ["git", "diff", baseCommit, rev].join(" ")), `git diff ${baseCommit} ${rev}`);
}

async function stagedDiff(g: PrivateGit, baseCommit: string, extra: string[]): Promise<string> {
  const result = await g.run(["diff", "--cached", ...PINNED_DIFF, ...extra, baseCommit], MAX_DIFF_CHARS);
  if (result.exitCode !== 0 || result.output.startsWith("[... ")) throw new GitError(`git diff failed or exceeded ${MAX_DIFF_CHARS} characters`, result);
  return result.output;
}

async function fullDiff(ws: Workspace, extra: string[], workTree = ws.dir): Promise<string> {
  return withPrivateGit(objectsDirOf(ws), workTree, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    return stagedDiff(g, ws.baseCommit, extra);
  });
}

/**
 * FNXC:AutonomousRunReview 2026-12-21-19:37:
 * Independent review of #33 (D4): the review fingerprint, the diff shown to the reviewer and the manifest were three separate stagings of the live tree, so a process swapping content between them could have the reviewer read one tree while another was fingerprinted.
 * All three now come from ONE staging, so they describe the same tree by construction; approval still requires the live tree to match this fingerprint.
 */
export async function reviewView(ws: Workspace): Promise<{ fingerprint: string; diff: string; manifest: ManifestEntry[] }> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    const fingerprint = approvalFingerprint(await stagedDiffBytes(g, ws.baseCommit));
    return { fingerprint, diff: await stagedDiff(g, ws.baseCommit, []), manifest: await stagedManifest(g, ws.baseCommit) };
  });
}

/** `diffFingerprint` of another work tree (a probe copy of the workspace) against the same base and object store. */
export async function workTreeFingerprint(ws: Workspace, workTree: string): Promise<string> {
  return approvalFingerprint(await fullDiffBytes(ws, workTree));
}

/** FNXC:AutonomousRunDelivery 2026-12-21-21:57: bind behavioral checks to the same staging as the approval fingerprint. */
export async function stagedCandidate(ws: Workspace): Promise<{ tree: string; fingerprint: string }> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async g => {
    await stageWorkTree(g, ws.baseCommit);
    const patch = await stagedDiffBytes(g, ws.baseCommit);
    return { tree: await g.ok(["write-tree"]), fingerprint: approvalFingerprint(patch) };
  });
}

/**
 * Atomic candidate snapshot with a binary, full-index patch and its exact staged tree object ID.
 *
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * The patch is the raw stdout bytes of `git diff --cached --binary --full-index`, so `git apply` on the pinned base reproduces `tree` exactly, including non-UTF-8 text, CRLF, mode, symlink and deletion changes.
 * The fingerprint is the SHA-256 of those exact bytes, which is also the content address of the stored patch file.
 */
export async function stagedCandidateArtifact(ws: Workspace): Promise<{ tree: string; patch: Buffer; fingerprint: string }> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    const patch = await stagedDiffBytes(g, ws.baseCommit);
    return { tree: await g.ok(["write-tree"]), patch, fingerprint: createHash("sha256").update(patch).digest("hex") };
  });
}

/** Git tree object ID for the exact recorded base commit, read through the controller's private Git view. */
export async function baseTreeSha(ws: Workspace): Promise<string> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => g.ok(["rev-parse", `${ws.baseCommit}^{tree}`]));
}

/** Full diff of the working tree (including untracked files) against the base commit. */
export async function diffAgainstBase(ws: Workspace): Promise<string> {
  return fullDiff(ws, []);
}

/** Versioned fingerprint of the exact full binary diff bytes against the base commit: equal exactly when the candidate change is byte-identical. */
export async function diffFingerprint(ws: Workspace): Promise<string> {
  return approvalFingerprint(await fullDiffBytes(ws));
}

/** The exact full binary diff bytes against the base commit: what `diffFingerprint` hashes, and the patch delivery applies (never decoded, so non-UTF-8 content is delivered unchanged). */
export async function binaryDiffAgainstBase(ws: Workspace): Promise<Buffer> {
  return fullDiffBytes(ws);
}

/** Versioned fingerprint of the exact diff bytes between the base commit and `rev`, rendered like `diffFingerprint`: equal exactly when the commit holds the approved change. */
/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-04:17:
 * D1-CRED operator ruling (DealSpec#23 8055324075): everything a push of `commit` makes reachable remotely, for the publication credential gate.
 * That is every commit in base..commit (every commit reachable from `commit` when the base branch is created on an empty remote), each commit's message and identities, and every blob of those commits that the remote's base does not already hold, as raw bytes (binary included).
 * Labels name the commit and path only.
 */
export async function outgoingContent(dir: string, baseCommit: string, commit: string, includeBase: boolean): Promise<Array<{ where: string; bytes: Buffer }>> {
  const run = async (args: string[], max = 64 * 1024 * 1024): Promise<Buffer> => {
    const result = await runProcessBytes("git", [...PINNED_CONFIG, ...args], { cwd: dir, timeoutMs: 120_000, maxStdoutBytes: max }, ["git", ...args].join(" "));
    if (result.exitCode !== 0 || result.overflowed) throw new GitError(`git ${args[0]} failed or exceeded its output limit while reading outgoing content`, { exitCode: result.exitCode, output: "" } as CommandResult);
    return result.stdout;
  };
  const blobsOf = async (rev: string) => (await run(["ls-tree", "-r", "-z", rev])).toString("utf8").split("\0").filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    const [, type, sha] = line.slice(0, tab).split(" ");
    return { type: type!, sha: sha!, path: line.slice(tab + 1) };
  }).filter((entry) => entry.type === "blob");
  const onRemote = new Set(includeBase ? [] : (await blobsOf(baseCommit)).map((b) => b.sha));
  const commits = (await run(["rev-list", includeBase ? commit : `${baseCommit}..${commit}`])).toString("utf8").split("\n").filter(Boolean);
  const out: Array<{ where: string; bytes: Buffer }> = [];
  const seen = new Set<string>();
  for (const c of commits) {
    out.push({ where: `commit ${c.slice(0, 12)} message and identities`, bytes: await run(["show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%B", c]) });
    for (const blob of await blobsOf(c)) {
      if (onRemote.has(blob.sha) || seen.has(blob.sha)) continue;
      seen.add(blob.sha);
      out.push({ where: `${blob.path} (commit ${c.slice(0, 12)})`, bytes: await run(["cat-file", "blob", blob.sha]) });
    }
  }
  return out;
}

export async function commitFingerprint(dir: string, baseCommit: string, rev: string): Promise<string> {
  return approvalFingerprint(await commitDiffBytes(dir, baseCommit, rev));
}

export interface ManifestEntry {
  path: string;
  /** git name-status letter: A, M, D, T. */
  status: string;
  added: number;
  deleted: number;
  binary: boolean;
}

/** Every changed path against the base commit, with status and line counts (binary files have no line counts), read through the private git dir. */
export async function diffManifest(ws: Workspace): Promise<ManifestEntry[]> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    return stagedManifest(g, ws.baseCommit);
  });
}

async function stagedManifest(g: PrivateGit, baseCommit: string): Promise<ManifestEntry[]> {
  {
    // FNXC:AutonomousRunReview 2026-12-21-19:37: like the diff, the manifest is never cut by the default 20 KB output cap (a large change would silently lose files).
    const numstat = (await stagedDiff(g, baseCommit, ["--numstat", "-z"])).split("\0").filter(Boolean);
    const statuses = (await stagedDiff(g, baseCommit, ["--name-status", "-z"])).split("\0").filter(Boolean);
    const status = new Map<string, string>();
    for (let i = 0; i + 1 < statuses.length; i += 2) status.set(statuses[i + 1]!, statuses[i]!);
    return numstat.map((line) => {
      // FNXC:AutonomousRunReview 2026-12-21-18:23: re-review found paths containing a TAB were truncated at it; numstat -z puts exactly two TAB-separated counts before the raw path.
      const first = line.indexOf("\t");
      const second = line.indexOf("\t", first + 1);
      const added = line.slice(0, first);
      const deleted = line.slice(first + 1, second);
      const path = line.slice(second + 1);
      const binary = added === "-" && deleted === "-";
      return { path, status: status.get(path) ?? "M", added: binary ? 0 : Number(added), deleted: binary ? 0 : Number(deleted), binary };
    });
  }
}

export async function changedFiles(ws: Workspace): Promise<string[]> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    const out = await g.ok(["diff", "--cached", "--name-only", "--no-renames", ws.baseCommit]);
    return out ? out.split("\n").filter(Boolean) : [];
  });
}

/**
 * Record the working tree as a commit on the workspace's current branch, built by the private git dir (no workspace config, hooks, filters or index), and point `ref` at it too.
 * Used to preserve a candidate awaiting an operator decision.
 */
export async function commitWorkTreeSnapshot(ws: Workspace, message: string, ref: string): Promise<string> {
  const parent = (await git(ws.dir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"])).output.trim();
  const commit = await withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async (g) => {
    await stageWorkTree(g, ws.baseCommit);
    const tree = await g.ok(["write-tree"]);
    return g.ok(["commit-tree", tree, ...(/^[0-9a-f]{40,64}$/.test(parent) ? ["-p", parent] : []), "-m", message]);
  });
  // update-ref never reads the index or runs filters; hooks (reference-transaction) are disabled by git().
  await gitOk(ws.dir, ["update-ref", "HEAD", commit]);
  await gitOk(ws.dir, ["update-ref", ref, commit]);
  return commit;
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-10:46:
 * Audit finding "incorrect branch delivery": committing and pushing from the coder's workspace delivered whatever its git state said. A coder `git checkout` put the final commit on another branch and pushed the unchanged run branch; a repointed `origin`, `url.*.insteadOf`, hooks or a `credential.helper` in the workspace's .git/config redirected the push or ran code with the push credentials.
 * Delivery now happens in a controller-owned clone that never ran model-driven commands: cloned from the repository URL recorded at preparation, at the recorded base commit, on the run's branch.
 * The approved binary patch is applied there, committed with hooks disabled, and the commit must reproduce the approval fingerprint before anything is pushed.
 * The push names the exact commit and branch, and the remote branch head is read back and must equal that commit.
 */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export async function prepareDeliveryClone(ws: Workspace, dir: string): Promise<Workspace> {
  await rm(dir, { recursive: true, force: true });
  if (ws.remoteWasEmpty) {
    // The base is the controller's empty root commit, which exists only in the workspace: fetch it (objects are verified on transfer) and check it is still exactly that.
    await mkdir(dir, { recursive: true });
    await gitOk(dir, ["init", "-q", "-b", ws.baseBranch]);
    // FNXC:AutonomousRunDelivery 2026-12-21-19:35: independent review of #33 (D2). This fetch read the delivery clone's own config, so a planted `url.<ws>.insteadOf = ext::…` ran code; it now runs from the private delivery git like every other delivery operation, and no remote is configured (pushes name the URL).
    const base = await withDeliveryGit(dir, async (g) => {
      await g.ok(["fetch", "-q", "--no-tags", "--no-write-fetch-head", ws.dir, ws.baseCommit]);
      return g.ok(["cat-file", "-p", ws.baseCommit]);
    });
    if (!base.startsWith(`tree ${EMPTY_TREE}\n`) || /^parent /m.test(base)) throw new GitError(`base commit ${ws.baseCommit} is not the empty root commit created for this run`);
    await gitOk(dir, ["update-ref", `refs/heads/${ws.baseBranch}`, ws.baseCommit]);
  } else {
    const clone = await runProcess("git", [...NO_HOOKS, "clone", "--quiet", "--no-local", "--template=", "--no-checkout", "--", ws.repo, dir], { cwd: process.cwd(), timeoutMs: 10 * 60_000, env: checkoutEnv, inheritEnv: false });
    if (clone.exitCode !== 0) throw new GitError(`could not clone ${ws.repo} for delivery`, clone);
    if ((await git(dir, ["cat-file", "-e", `${ws.baseCommit}^{commit}`])).exitCode !== 0) {
      await withDeliveryGit(dir, (g) => g.run(["fetch", "-q", "--no-tags", "--no-write-fetch-head", ws.repo, ws.baseCommit]));
      if ((await git(dir, ["cat-file", "-e", `${ws.baseCommit}^{commit}`])).exitCode !== 0) throw new GitError(`base commit ${ws.baseCommit} is no longer available from ${ws.repo}`);
    }
  }
  // No checkout: the delivery commit is built in the object store, so nothing reads or writes the clone's working tree (no filters, no attributes).
  await gitOk(dir, ["update-ref", `refs/heads/${ws.branch}`, ws.baseCommit]);
  await gitOk(dir, ["symbolic-ref", "HEAD", `refs/heads/${ws.branch}`]);
  return { ...ws, dir };
}

/** Apply the approved binary patch in the delivery clone and commit it (hooks disabled); returns the commit. */
export async function commitApprovedPatch(delivery: Workspace, patchFile: string, message: string): Promise<string> {
  const commit = await withDeliveryGit(delivery.dir, async (g) => {
    await g.ok(["read-tree", delivery.baseCommit]);
    await g.ok(["apply", "--cached", "--binary", "--whitespace=nowarn", patchFile]);
    const tree = await g.ok(["write-tree"]);
    // The operator's configured identity (global config) when there is one, else a Fusion identity; the clone's own config is never read.
    const hasName = (await g.run(["config", "user.name"])).exitCode === 0;
    // FNXC:AutonomousRunDelivery 2026-12-21-19:35: independent review of #33. The message went through a file in the run directory, which run commands can write and which the fingerprint does not cover; it is now passed on stdin.
    return g.ok([...(hasName ? [] : IDENTITY), "commit-tree", tree, "-p", delivery.baseCommit], { input: cleanMessage(message) });
  });
  await gitOk(delivery.dir, ["update-ref", `refs/heads/${delivery.branch}`, commit]);
  return commit;
}

/** Push exactly `commit` to the run branch (and the base branch of a once-empty remote), then read the remote branch head back. */
export async function pushBranch(delivery: Workspace, commit: string, includeBase: boolean): Promise<void> {
  await withDeliveryGit(delivery.dir, async (g) => {
    if (includeBase) await g.ok(["push", "-q", delivery.repo, `${delivery.baseCommit}:refs/heads/${delivery.baseBranch}`]);
    await g.ok(["push", "-q", delivery.repo, `${commit}:refs/heads/${delivery.branch}`]);
    const head = await lsRemoteHead(g, delivery);
    if (head !== commit) throw new GitError(`pushed ${commit} but the remote branch ${delivery.branch} points at ${head || "nothing"}`);
  });
}

async function lsRemoteHead(g: PrivateGit, delivery: Workspace): Promise<string> {
  const remote = await g.ok(["ls-remote", delivery.repo, `refs/heads/${delivery.branch}`]);
  return remote.split(/\s+/)[0] ?? "";
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-19:14:
 * Codex acceptance F3: a resumed run that already pushed must not trust its saved `pushed` flag.
 * Re-read the run branch on the remote, through the same config-isolated delivery git as the push, and return its head ("" when the branch is gone).
 */
export async function remoteBranchHead(delivery: Workspace): Promise<string> {
  return withDeliveryGit(delivery.dir, (g) => lsRemoteHead(g, delivery));
}

