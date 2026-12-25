/** Candidate artifacts must reproduce the exact text, binary and untracked tree from a pinned base after delivery fails. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { persistCandidateSnapshot } from "../candidate-store.js";
import { prepareWorkspace } from "../workspace.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

describe("candidate artifact reconstruction", () => {
  it("round-trips a failed candidate's exact base, text, binary and untracked tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-candidate-roundtrip-"));
    try {
      const remote = join(root, "remote.git");
      const seed = join(root, "seed");
      const workspaceDir = join(root, "workspace");
      const reconstructed = join(root, "reconstructed");
      const artifactDir = join(root, "artifacts");
      mkdirSync(seed);
      mkdirSync(artifactDir);
      git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
      git(seed, "init", "-q", "-b", "main");
      writeFileSync(join(seed, "text.txt"), "base text\n");
      writeFileSync(join(seed, "base.bin"), Buffer.from([0, 1, 2, 127, 128, 255]));
      git(seed, "add", "text.txt", "base.bin");
      git(seed, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "base");
      const baseCommit = git(seed, "rev-parse", "HEAD");
      const baseTreeSha = git(seed, "rev-parse", "HEAD^{tree}");
      git(seed, "push", "-q", remote, "main");

      const workspace = await prepareWorkspace({ repo: remote, dir: workspaceDir, branch: "fusion/candidate-roundtrip", baseBranch: "main", baseCommit });
      writeFileSync(join(workspaceDir, "text.txt"), "candidate text\n");
      writeFileSync(join(workspaceDir, "base.bin"), Buffer.from([255, 128, 127, 2, 1, 0]));
      writeFileSync(join(workspaceDir, "new.bin"), Buffer.from([0, 255, 42, 10, 13, 128]));
      writeFileSync(join(workspaceDir, "new.txt"), "untracked candidate\n");

      const snapshot = await persistCandidateSnapshot({
        runDir: artifactDir, runId: "run-roundtrip", task: "preserve binary changes", arm: "fusion", createdAt: "2026-12-23T00:00:00.000Z", phase: "delivering",
        models: { planner: "replay/test", coder: "replay/test", reviewer: "replay/test" }, modelConfig: { verifyCommand: "pytest", scopeDigest: "scope-sha" },
        workspace, disposition: "failed",
        verification: [{ command: "pytest", exitCode: 1, timedOut: false, passed: false }],
        reviews: [{ round: 1, verdict: "revise", summary: "publication unavailable" }],
      });
      expect(snapshot).toMatchObject({ baseCommit, baseTreeSha, task: "preserve binary changes", arm: "fusion", phase: "delivering", runExitCode: 1, disposition: "failed", accepted: false });
      expect(snapshot.candidateTreeSha).not.toBe(baseTreeSha);
      expect(snapshot.patchSizeBytes).toBeGreaterThan(0);
      const patch = readFileSync(snapshot.patchPath!, "utf8");
      expect(patch).toContain("GIT binary patch");
      expect(patch).toMatch(/index [a-f0-9]{40}\.\.[a-f0-9]{40}/);
      expect(patch).toContain("new.bin");
      expect(patch).toContain("new.txt");

      git(root, "clone", "-q", remote, reconstructed);
      git(reconstructed, "checkout", "-q", "--detach", baseCommit);
      execFileSync("git", ["apply", "--binary", snapshot.patchPath!], { cwd: reconstructed, stdio: "pipe" });
      git(reconstructed, "add", "-A", "--", ".");
      expect(git(reconstructed, "write-tree")).toBe(snapshot.candidateTreeSha);
      expect(readFileSync(join(reconstructed, "base.bin"))).toEqual(Buffer.from([255, 128, 127, 2, 1, 0]));
      expect(readFileSync(join(reconstructed, "new.bin"))).toEqual(Buffer.from([0, 255, 42, 10, 13, 128]));
      expect(readFileSync(join(reconstructed, "new.txt"), "utf8")).toBe("untracked candidate\n");
      expect(JSON.parse(readFileSync(join(artifactDir, "candidate.json"), "utf8"))).toMatchObject({ baseCommit, baseTreeSha, candidateTreeSha: snapshot.candidateTreeSha, accepted: false, disposition: "failed", taskSha256: expect.any(String), modelConfigSha256: expect.any(String) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
