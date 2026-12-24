/** FNXC:AutonomousRunPersistence 2026-12-23-21:00: Candidate files must remain complete across interruption and retain exact base, patch, verification and disposition evidence. */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const candidateDiff = vi.hoisted(() => ({ patch: "diff --git a/a.txt b/a.txt\n+candidate\n", fingerprint: "" }));
vi.mock("../workspace.js", () => ({
  stagedCandidateArtifact: async () => ({ tree: "candidate-tree-sha", patch: Buffer.from(candidateDiff.patch, "utf8"), fingerprint: candidateDiff.fingerprint }),
  baseTreeSha: async () => "base-tree-sha",
}));

import { persistCandidateSnapshot, replaceCandidatePatch } from "../candidate-store.js";

const roots: string[] = [];
async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "fusion-candidate-store-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("candidate persistence", () => {
  it("atomically saves patch identity with base, verification, review and unapproved disposition", async () => {
    candidateDiff.fingerprint = createHash("sha256").update(candidateDiff.patch).digest("hex");
    const dir = await root();
    const workspace = { dir: join(dir, "repo"), baseCommit: "base-sha", repo: "test/repo", branch: "fusion/run", baseBranch: "main", remoteWasEmpty: false } as never;
    const snapshot = await persistCandidateSnapshot({
      runDir: dir, runId: "run-1", task: "add a value", arm: "fusion", createdAt: "2026-12-23T00:00:00.000Z", phase: "review",
      models: { planner: "openai/test", coder: "openai/test", reviewer: "openai/test" }, modelConfig: { verifyCommand: "npm test", scopeDigest: "scope-sha" },
      workspace, disposition: "review_escalated",
      verification: [{ command: "npm test", exitCode: 0, timedOut: false, passed: true }],
      reviews: [{ round: 1, verdict: "revise", summary: "needs work", escalation: "review_escalated" }],
    });
    expect(await readFile(join(dir, "candidate.patch"), "utf8")).toBe(candidateDiff.patch);
    expect(JSON.parse(await readFile(join(dir, "candidate.json"), "utf8"))).toMatchObject({
      schemaVersion: 2, runId: "run-1", task: "add a value", arm: "fusion", phase: "review", runExitCode: 1,
      baseCommit: "base-sha", baseTreeSha: "base-tree-sha", candidateTreeSha: "candidate-tree-sha",
      patchPath: join(dir, `candidate-${snapshot.candidateSha256}.patch`), patchSha256: snapshot.candidateSha256, patchSizeBytes: Buffer.byteLength(candidateDiff.patch),
      disposition: "review_escalated", accepted: false, verification: [{ command: "npm test", passed: true }],
    });
    expect(await readFile(snapshot.patchPath!, "utf8")).toBe(candidateDiff.patch);
    expect(snapshot.candidateSha256).toBe(snapshot.patchSha256);
  });

  /*
  FNXC:AutonomousRunPersistence 2026-12-24-10:10:
  Fault injection for a corrupted content-addressed patch: the next snapshot of the same candidate must restore the exact bytes instead of failing, because a throw here blocks every later snapshot (including the cancellation checkpoint).
  */
  it("restores a content-addressed patch whose bytes were corrupted, and keeps persisting snapshots", async () => {
    candidateDiff.fingerprint = createHash("sha256").update(candidateDiff.patch).digest("hex");
    const dir = await root();
    const workspace = { dir: join(dir, "repo"), baseCommit: "base-sha", repo: "test/repo", branch: "fusion/run", baseBranch: "main", remoteWasEmpty: false } as never;
    const input = {
      runDir: dir, runId: "run-1", task: "add a value", arm: "fusion" as const, createdAt: "2026-12-23T00:00:00.000Z", phase: "review" as const,
      models: { planner: "openai/test" }, modelConfig: {}, workspace, verification: [], reviews: [],
    };
    const first = await persistCandidateSnapshot({ ...input, disposition: "in_progress" });
    for (const corrupt of ["", "diff --git a/a.txt b/a.txt\n+tampered\n", candidateDiff.patch.slice(0, 10)]) {
      await writeFile(first.patchPath!, corrupt);
      const next = await persistCandidateSnapshot({ ...input, disposition: "interrupted" });
      expect(next.patchPath).toBe(first.patchPath);
      const bytes = await readFile(first.patchPath!);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(first.candidateSha256);
      expect(await readFile(join(dir, "candidate.patch"), "utf8")).toBe(candidateDiff.patch);
      expect(JSON.parse(await readFile(join(dir, "candidate.json"), "utf8"))).toMatchObject({ disposition: "interrupted", patchSha256: first.candidateSha256 });
    }
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the previous complete patch when a process stops before rename", async () => {
    const dir = await root();
    const path = join(dir, "candidate.patch");
    await writeFile(path, "previous-complete\n");
    await expect(replaceCandidatePatch(path, "partial-next\n", { afterStage: (stage) => { if (stage === "synced-temp") throw new Error("simulated interruption"); } })).rejects.toThrow("simulated interruption");
    expect(await readFile(path, "utf8")).toBe("previous-complete\n");
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the renamed full patch when interruption follows the atomic rename", async () => {
    const dir = await root();
    const path = join(dir, "candidate.patch");
    await writeFile(path, "previous-complete\n");
    await expect(replaceCandidatePatch(path, "next-complete\n", { afterStage: (stage) => { if (stage === "renamed") throw new Error("simulated interruption"); } })).rejects.toThrow("simulated interruption");
    expect(await readFile(path, "utf8")).toBe("next-complete\n");
  });

  it("binds the safe model and runtime configuration to a canonical digest", async () => {
    candidateDiff.fingerprint = createHash("sha256").update(candidateDiff.patch).digest("hex");
    const dir = await root();
    const workspace = { dir: join(dir, "repo"), baseCommit: "base-sha", repo: "test/repo", branch: "fusion/run", baseBranch: "main", remoteWasEmpty: false } as never;
    const common = {
      runDir: dir, runId: "run-config", task: "change a value", arm: "fusion", createdAt: "2026-12-23T00:00:00.000Z", phase: "coding",
      models: { planner: "openai/test" }, workspace, disposition: "in_progress" as const, verification: [], reviews: [],
    };
    const first = await persistCandidateSnapshot({ ...common, modelConfig: { reasoning: { mode: "fixed", level: "low" }, verifyCommand: "npm test" } });
    const reordered = await persistCandidateSnapshot({ ...common, modelConfig: { verifyCommand: "npm test", reasoning: { level: "low", mode: "fixed" } } });
    const changed = await persistCandidateSnapshot({ ...common, modelConfig: { reasoning: { mode: "fixed", level: "medium" }, verifyCommand: "npm test" } });
    expect(first.modelConfigSha256).toBe(reordered.modelConfigSha256);
    expect(first.modelConfigSha256).not.toBe(changed.modelConfigSha256);
  });
});
