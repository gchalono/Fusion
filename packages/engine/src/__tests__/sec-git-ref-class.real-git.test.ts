import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings, Task, TaskDetail, TaskStore } from "@fusion/core";
import { isCanonicalObjectId } from "../util/canonical-object-id.js";
import { resolveDiffBaseRef } from "../executor/worktree-git-refs.js";
import { reconcileStepsFromGitHistory } from "../executor/reconcile-steps-from-git-history.js";
import { detectWorkspaceMainCheckoutWork } from "../executor/workspace-main-checkout-guard.js";
import { probeDivergence, runAutoPrerebase } from "../merge/merger-auto-prerebase.js";

/*
FNXC:SecurityDisposition 2026-12-22-23:50:
SEC-GIT-REF class regression (Claude-3's review of Fusion#104): every engine sink that consumes a persisted commit id must refuse a non-canonical value before it reaches a shell or git's option parser, and must keep working for real ids.
Each hostile value below tries to run `touch <marker>` through the shell or to make git write a file through an option such as `--output`, so a clean marker directory proves no sink executed or interpreted it.
*/
const hasGit = spawnSync("git", ["--version"], { stdio: "pipe" }).status === 0;
const describeIfGit = hasGit ? describe : describe.skip;

function hostileValues(markerDir: string): string[] {
  const marker = path.join(markerDir, "pwned");
  return [
    `$(touch ${marker})`,
    `\`touch ${marker}\``,
    `deadbeef;touch ${marker}`,
    `deadbeef" ; touch ${marker} ; "`,
    `deadbeef\ntouch ${marker}`,
    `--output=${marker}`,
    `-o${marker}`,
    "abc123",
    "HEAD",
    "A".repeat(40),
  ];
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function commit(cwd: string, file: string, message: string, date?: string): string {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, "add", file);
  const env = date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env;
  execFileSync("git", ["commit", "-q", "-m", message], { cwd, env, stdio: "pipe" });
  return git(cwd, "rev-parse", "HEAD");
}

describe("isCanonicalObjectId", () => {
  it("accepts only full lowercase SHA-1 and SHA-256 ids", () => {
    expect(isCanonicalObjectId("a".repeat(40))).toBe(true);
    expect(isCanonicalObjectId("0123456789abcdef".repeat(4))).toBe(true);
    for (const value of hostileValues("/nonexistent").concat(["", "a".repeat(39), "a".repeat(41), "a".repeat(63), `${"a".repeat(40)}\n`])) {
      expect(isCanonicalObjectId(value)).toBe(false);
    }
    for (const value of [undefined, null, 42, {}, ["a".repeat(40)]]) {
      expect(isCanonicalObjectId(value)).toBe(false);
    }
  });
});

describeIfGit("SEC-GIT-REF class: persisted commit ids never reach a shell or git's option parser", () => {
  let repo: string;
  let markerDir: string;
  let base: string;

  beforeEach(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), "fusion-sec-git-ref-"));
    markerDir = mkdtempSync(path.join(os.tmpdir(), "fusion-sec-git-ref-marker-"));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    base = commit(repo, "a.txt", "initial");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(markerDir, { recursive: true, force: true });
  });

  const markerDirIsClean = () => expect(readdirSync(markerDir)).toEqual([]);

  it("resolveDiffBaseRef returns a valid stored id unchanged and replaces a hostile one with a computed canonical base", async () => {
    commit(repo, "b.txt", "second");
    expect(await resolveDiffBaseRef(repo, base)).toBe(base);
    for (const hostile of hostileValues(markerDir)) {
      const resolved = await resolveDiffBaseRef(repo, hostile);
      expect(resolved).not.toBe(hostile);
      expect(isCanonicalObjectId(resolved)).toBe(true);
    }
    markerDirIsClean();
  });

  describe("reconcileStepsFromGitHistory", () => {
    function deps() {
      return {
        store: {
          updateStep: vi.fn().mockResolvedValue({ steps: [] }),
          logEntry: vi.fn().mockResolvedValue(undefined),
          getTask: vi.fn().mockResolvedValue({ steps: [{ status: "done" }, { status: "done" }] }),
          updateTask: vi.fn().mockResolvedValue(undefined),
        } as unknown as TaskStore,
        getRunContextFor: () => undefined,
        resolveTaskStepSource: () => undefined,
      };
    }
    function detail(baseCommitSha: string): TaskDetail {
      return { id: "FN-77", baseCommitSha, steps: [{ name: "zero", status: "done" }, { name: "one", status: "pending" }] } as unknown as TaskDetail;
    }

    it("still marks a step done from history for a canonical stored base", async () => {
      commit(repo, "s1.txt", "feat(FN-77): complete Step 1");
      const d = deps();
      await reconcileStepsFromGitHistory(d, "FN-77", detail(base), repo);
      expect(d.store.updateStep).toHaveBeenCalledWith("FN-77", 1, "done");
    });

    it("never runs git with a hostile stored base and leaves steps untouched", async () => {
      commit(repo, "s1.txt", "feat(FN-77): complete Step 1");
      for (const hostile of hostileValues(markerDir)) {
        const d = deps();
        await reconcileStepsFromGitHistory(d, "FN-77", detail(hostile), repo);
        expect(d.store.updateStep).not.toHaveBeenCalled();
      }
      markerDirIsClean();
    });
  });

  describe("workspace main-checkout guard", () => {
    const settings = {} as Settings;
    function guardTask(baseCommitSha: string, start: string): Task {
      return {
        id: "FN-1001", title: "guard", description: "", column: "in-progress", dependencies: [], steps: [], currentStep: 0, log: [],
        createdAt: start, updatedAt: start, firstExecutionAt: start, executionStartedAt: start,
        workspaceWorktrees: { "repo-a": { worktreePath: path.join(markerDir, "elsewhere"), baseCommitSha } },
      } as unknown as Task;
    }

    let root: string;
    beforeEach(() => {
      root = mkdtempSync(path.join(os.tmpdir(), "fusion-sec-git-ref-ws-"));
      const sub = path.join(root, "repo-a");
      execFileSync("git", ["clone", "-q", repo, sub], { stdio: "pipe" });
      git(sub, "config", "user.email", "test@example.com");
      git(sub, "config", "user.name", "Test User");
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("keeps treating a commit reachable from a canonical stored base as historical, not a violation", async () => {
      const sub = path.join(root, "repo-a");
      const start = new Date(Date.now() - 60_000).toISOString();
      const later = new Date(Date.now() - 30_000).toISOString();
      commit(sub, "x.txt", "fix(FN-1001): historical", later);
      const tip = git(sub, "rev-parse", "HEAD");
      const result = await detectWorkspaceMainCheckoutWork({ rootDir: root, settings }, guardTask(tip, start), ["repo-a"], []);
      expect(result.violations).toEqual([]);
    });

    it("never runs git with a hostile stored base and stays fail-closed", async () => {
      const sub = path.join(root, "repo-a");
      const start = new Date(Date.now() - 60_000).toISOString();
      const later = new Date(Date.now() - 30_000).toISOString();
      const attributed = commit(sub, "y.txt", "fix(FN-1001): direct main edit", later);
      for (const hostile of hostileValues(markerDir)) {
        const result = await detectWorkspaceMainCheckoutWork({ rootDir: root, settings }, guardTask(hostile, start), ["repo-a"], []);
        expect(result.violations).toEqual([expect.objectContaining({ repo: "repo-a", commits: [attributed], evidence: "task-attributed-commit" })]);
      }
      markerDirIsClean();
    });
  });

  describe("auto-prerebase", () => {
    it("probeDivergence still counts commits for a canonical base", async () => {
      commit(repo, "c.txt", "third");
      await expect(probeDivergence({ rootDir: repo, baseCommitSha: base })).resolves.toEqual({ commitsBehind: 1, changedFiles: ["c.txt"] });
    });

    it("probeDivergence refuses a hostile base without running git", async () => {
      for (const hostile of hostileValues(markerDir)) {
        await expect(probeDivergence({ rootDir: repo, baseCommitSha: hostile })).rejects.toThrow();
      }
      markerDirIsClean();
    });

    it("runAutoPrerebase refuses a hostile main head and still rebases onto a canonical one", async () => {
      const logger = { log: vi.fn(), warn: vi.fn() };
      for (const hostile of hostileValues(markerDir)) {
        const result = await runAutoPrerebase({ rootDir: repo, worktreePath: repo, branch: "main", taskId: "FN-1", mainHead: hostile, logger });
        expect(result.ok).toBe(false);
      }
      markerDirIsClean();
      const head = git(repo, "rev-parse", "HEAD");
      await expect(runAutoPrerebase({ rootDir: repo, worktreePath: repo, branch: "main", taskId: "FN-1", mainHead: head, logger })).resolves.toMatchObject({ ok: true, mainHead: head });
    });
  });
});
