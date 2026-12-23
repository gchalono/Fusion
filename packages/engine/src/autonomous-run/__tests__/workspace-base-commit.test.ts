/** FNXC:AutonomousRunDelivery 2026-12-23-21:00: A repeatable coding run must acquire the exact requested starting commit even when the target branch has advanced. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareWorkspace } from "../workspace.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

describe("exact repository base acquisition", () => {
  it("starts the candidate from the requested commit while retaining the target branch head", async () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-pinned-base-"));
    try {
      const remote = join(root, "remote.git");
      const seed = join(root, "seed");
      const workspaceDir = join(root, "workspace");
      mkdirSync(seed);
      git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
      git(seed, "init", "-q", "-b", "main");
      writeFileSync(join(seed, "value.txt"), "base\n");
      git(seed, "add", "value.txt");
      git(seed, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "base");
      const requested = git(seed, "rev-parse", "HEAD");
      git(seed, "remote", "add", "origin", remote);
      git(seed, "push", "-q", "origin", "main");
      writeFileSync(join(seed, "value.txt"), "advanced\n");
      git(seed, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qam", "advance");
      const targetHead = git(seed, "rev-parse", "HEAD");
      git(seed, "push", "-q", "origin", "main");

      const workspace = await prepareWorkspace({ repo: remote, dir: workspaceDir, branch: "fusion/pinned", baseBranch: "main", baseCommit: requested });
      expect(workspace.baseCommit).toBe(requested);
      expect(git(workspaceDir, "rev-parse", "HEAD")).toBe(requested);
      expect(git(workspaceDir, "rev-parse", "refs/remotes/origin/main")).toBe(targetHead);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects abbreviated or malformed commit identifiers before cloning", async () => {
    await expect(prepareWorkspace({ repo: "/nonexistent", dir: join(tmpdir(), "fusion-invalid-base"), branch: "fusion/test", baseCommit: "deadbeef" })).rejects.toThrow(/full 40- or 64-character/);
  });

  it("refuses a full commit identifier that the repository cannot provide", async () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-missing-base-"));
    try {
      const remote = join(root, "remote.git");
      const seed = join(root, "seed");
      mkdirSync(seed);
      git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
      git(seed, "init", "-q", "-b", "main");
      writeFileSync(join(seed, "value.txt"), "base\n");
      git(seed, "add", "value.txt");
      git(seed, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "base");
      git(seed, "push", "-q", remote, "main");
      await expect(prepareWorkspace({ repo: remote, dir: join(root, "workspace"), branch: "fusion/pinned", baseCommit: "0".repeat(40) })).rejects.toThrow(/could not acquire requested base commit/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
