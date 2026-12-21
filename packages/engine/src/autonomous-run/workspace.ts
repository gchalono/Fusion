/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Repository workspace for `fn run`: clone (or copy-clone a local path) into an isolated per-run directory, create a dedicated `fusion/...` branch, and expose the git operations the pipeline needs (diff, commit, push).
 * Requirements: work on a disposable clone so the user's checkout is never mutated; support genuinely empty GitHub repositories (fresh test repos) by initializing a base branch; never force-push.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { runProcess, type CommandResult } from "./process.js";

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
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export async function git(dir: string, args: string[], timeoutMs = 120_000): Promise<CommandResult> {
  return runProcess("git", [...NO_HOOKS, ...args], { cwd: dir, timeoutMs }, ["git", ...args].join(" "));
}

export async function gitOk(dir: string, args: string[], timeoutMs?: number): Promise<string> {
  const result = await git(dir, args, timeoutMs);
  if (result.exitCode !== 0) throw new GitError(`git ${args.join(" ")} failed`, result);
  return result.output.trim();
}

/** GitHub https URL, ssh URL, or `owner/repo` shorthand; anything else is treated as a local path or git URL. */
export function normalizeRepoSpec(spec: string): string {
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
export const GENERATED_ARTIFACTS = ["__pycache__/", "*.pyc", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", "node_modules/", ".venv/", "venv/", ".coverage", "coverage/", ".DS_Store", ".pi/", ".fusion/"];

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
}

export async function prepareWorkspace(options: PrepareWorkspaceOptions): Promise<Workspace> {
  const repo = normalizeRepoSpec(options.repo);
  await mkdir(options.dir, { recursive: true });
  const clone = await runProcess("git", ["clone", "--quiet", ...(options.baseBranch ? ["--branch", options.baseBranch] : []), repo, options.dir], { cwd: process.cwd(), timeoutMs: 10 * 60_000 });
  if (clone.exitCode !== 0) throw new GitError(`could not clone ${repo}`, clone);

  const hasHead = (await git(options.dir, ["rev-parse", "--verify", "HEAD"])).exitCode === 0;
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
  await appendFile(join(options.dir, ".git", "info", "exclude"), `\n# fusion run: generated artifacts\n${GENERATED_ARTIFACTS.join("\n")}\n`);
  const baseCommit = await gitOk(options.dir, ["rev-parse", "HEAD"]);
  await gitOk(options.dir, ["checkout", "-q", "-b", options.branch]);
  return { dir: options.dir, repo, baseBranch, branch: options.branch, remoteWasEmpty: !hasHead, baseCommit };
}

/*
FNXC:AutonomousRunReview 2026-12-21-00:29:
In Assignment 4b (parse catastrophic backtracking) every revision passed the suite and the upstream held-out test, yet silently broke inputs that used to match (single-character left-aligned values, multi-space separators, a crash on custom fill); nobody could cheaply run the original code side by side.
A detached checkout of the base commit gives the coder and the reviewer an unmodified reference implementation for differential checks of behavior that must be preserved.
*/
/** Create (or reuse) a detached checkout of the workspace's base commit at `dest`, outside the working tree so it is never committed. */
export async function snapshotBase(repoDir: string, baseCommit: string, dest: string): Promise<string> {
  if (existsSync(join(dest, ".git"))) return dest;
  await gitOk(repoDir, ["worktree", "add", "-q", "--detach", dest, baseCommit], 120_000);
  return dest;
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

async function renderDiff(dir: string, args: string[]): Promise<string> {
  const result = await runProcess("git", [...PINNED_CONFIG, "diff", ...PINNED_DIFF, ...args], { cwd: dir, timeoutMs: 120_000, maxOutputChars: MAX_DIFF_CHARS });
  if (result.exitCode !== 0 || result.output.startsWith("[... ")) throw new GitError(`git diff ${args.join(" ")} failed or exceeded ${MAX_DIFF_CHARS} characters`, result);
  return result.output;
}

async function fullDiff(ws: Workspace, extra: string[]): Promise<string> {
  await gitOk(ws.dir, [...PINNED_CONFIG, "add", "-A", "--intent-to-add"]);
  return renderDiff(ws.dir, [...extra, ws.baseCommit]);
}

/** Full diff of the working tree (including untracked files) against the base commit. */
export async function diffAgainstBase(ws: Workspace): Promise<string> {
  return fullDiff(ws, []);
}

/** SHA-256 of the full binary diff against the base commit: identical exactly when the candidate change is identical, binary files included. */
export async function diffFingerprint(ws: Workspace): Promise<string> {
  return createHash("sha256").update(await fullDiff(ws, ["--binary"])).digest("hex");
}

/** The full binary diff against the base commit: the exact bytes `diffFingerprint` hashes, and the patch delivery applies. */
export async function binaryDiffAgainstBase(ws: Workspace): Promise<string> {
  return fullDiff(ws, ["--binary"]);
}

/** SHA-256 of the binary diff between the base commit and `rev`, rendered exactly like `diffFingerprint`: equal exactly when the commit holds the approved change. */
export async function commitFingerprint(dir: string, baseCommit: string, rev: string): Promise<string> {
  return createHash("sha256").update(await renderDiff(dir, ["--binary", baseCommit, rev])).digest("hex");
}

export async function changedFiles(ws: Workspace): Promise<string[]> {
  await gitOk(ws.dir, ["add", "-A", "--intent-to-add"]);
  const out = await gitOk(ws.dir, ["diff", "--name-only", ws.baseCommit]);
  return out ? out.split("\n").filter(Boolean) : [];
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
    await gitOk(dir, ["remote", "add", "origin", ws.repo]);
    await gitOk(dir, ["fetch", "-q", "--no-tags", ws.dir, ws.baseCommit]);
    const base = await gitOk(dir, ["cat-file", "-p", ws.baseCommit]);
    if (!base.startsWith(`tree ${EMPTY_TREE}\n`) || /^parent /m.test(base)) throw new GitError(`base commit ${ws.baseCommit} is not the empty root commit created for this run`);
    await gitOk(dir, ["update-ref", `refs/heads/${ws.baseBranch}`, ws.baseCommit]);
  } else {
    const clone = await runProcess("git", [...NO_HOOKS, "clone", "--quiet", "--no-checkout", "--branch", ws.baseBranch, ws.repo, dir], { cwd: process.cwd(), timeoutMs: 10 * 60_000 });
    if (clone.exitCode !== 0) throw new GitError(`could not clone ${ws.repo} for delivery`, clone);
    if ((await git(dir, ["cat-file", "-e", `${ws.baseCommit}^{commit}`])).exitCode !== 0) {
      await git(dir, ["fetch", "-q", "--no-tags", "origin", ws.baseCommit], 5 * 60_000);
      if ((await git(dir, ["cat-file", "-e", `${ws.baseCommit}^{commit}`])).exitCode !== 0) throw new GitError(`base commit ${ws.baseCommit} is no longer available from ${ws.repo}`);
    }
  }
  await gitOk(dir, ["checkout", "-q", "-b", ws.branch, ws.baseCommit]);
  return { ...ws, dir };
}

/** Apply the approved binary patch in the delivery clone and commit it (hooks disabled); returns the commit. */
export async function commitApprovedPatch(delivery: Workspace, patchFile: string, message: string): Promise<string> {
  await gitOk(delivery.dir, ["apply", "--index", "--binary", "--whitespace=nowarn", patchFile]);
  const hasName = (await git(delivery.dir, ["config", "user.name"])).exitCode === 0;
  await gitOk(delivery.dir, [...(hasName ? [] : IDENTITY), "commit", "-q", "--no-verify", "-m", message]);
  return gitOk(delivery.dir, ["rev-parse", "HEAD"]);
}

/** Push exactly `commit` to the run branch (and the base branch of a once-empty remote), then read the remote branch head back. */
export async function pushBranch(delivery: Workspace, commit: string, includeBase: boolean): Promise<void> {
  if (includeBase) await gitOk(delivery.dir, ["push", "-q", "origin", `${delivery.baseCommit}:refs/heads/${delivery.baseBranch}`], 5 * 60_000);
  await gitOk(delivery.dir, ["push", "-q", "origin", `${commit}:refs/heads/${delivery.branch}`], 5 * 60_000);
  const remote = await gitOk(delivery.dir, ["ls-remote", "origin", `refs/heads/${delivery.branch}`], 2 * 60_000);
  const head = remote.split(/\s+/)[0];
  if (head !== commit) throw new GitError(`pushed ${commit} but the remote branch ${delivery.branch} points at ${head || "nothing"}`);
}

/** Point the workspace's run branch at the delivered commit (files are already identical), so the operator's local view matches what was pushed. */
export async function mirrorDeliveredCommit(ws: Workspace, deliveryDir: string, commit: string): Promise<void> {
  await gitOk(ws.dir, ["fetch", "-q", "--no-tags", deliveryDir, commit]);
  await gitOk(ws.dir, ["update-ref", `refs/heads/${ws.branch}`, commit]);
  await gitOk(ws.dir, ["symbolic-ref", "HEAD", `refs/heads/${ws.branch}`]);
  await gitOk(ws.dir, ["reset", "-q", "--mixed", commit]);
}
