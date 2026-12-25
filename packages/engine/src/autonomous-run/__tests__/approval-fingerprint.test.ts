/**
 * FNXC:AutonomousRunApproval 2026-12-23-23:27:
 * Adversarial regression for the approval fingerprint vulnerability: fingerprints hashed UTF-8-decoded `git diff` output, so non-UTF-8 bytes collapsed to U+FFFD.
 * The two candidates below differ only in invalid-UTF-8 bytes and were ground so their abbreviated blob IDs (the only other place their diffs differ) collide at Git's default 7 characters.
 * Under the lossy scheme they shared one approval; under the versioned byte-exact scheme every fingerprint surface tells them apart, an approval of one is refused for the other, and legacy approvals require a fresh review.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { invalidateLegacyApproval, type RunState } from "../pipeline.js";
import {
  approvalFingerprint, binaryDiffAgainstBase, commitApprovedPatch, commitFingerprint, diffFingerprint, isCurrentApprovalFingerprint,
  prepareDeliveryClone, prepareWorkspace, reviewView, stagedCandidate, stagedCandidateArtifact, workTreeFingerprint, type Workspace,
} from "../workspace.js";

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const ident = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

/** "v" + five lone UTF-8 continuation bytes + "\n": each decodes to "v\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\n", and both blob IDs start with db22427. */
const CANDIDATE_A = Buffer.from("76969c8180800a", "hex");
const CANDIDATE_B = Buffer.from("76a9aa8180800a", "hex");
const FP2 = /^fp2:sha256:[0-9a-f]{64}$/;

function blobId(content: Buffer): string {
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content])).digest("hex");
}

/** The pre-fix fingerprint: SHA-256 of the UTF-8-decoded pinned `git diff --binary` text, exactly as the runner used to decode it. */
function lossyLegacyFingerprint(dir: string, ...revs: string[]): string {
  const raw = execFileSync("git", ["-c", "core.quotePath=true", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--binary", ...revs], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  return createHash("sha256").update(raw.toString("utf8")).digest("hex");
}

interface Fixture { root: string; remote: string; baseCommit: string }

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "fusion-approval-fingerprint-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "x.txt"), "v\n");
  git(seed, "add", "-A");
  git(seed, ...ident, "commit", "-q", "-m", "base");
  git(seed, "push", "-q", remote, "main");
  return { root, remote, baseCommit: git(seed, "rev-parse", "HEAD") };
}

async function candidate(f: Fixture, name: string, content: Buffer): Promise<Workspace> {
  const ws = await prepareWorkspace({ repo: f.remote, dir: join(f.root, name), branch: `fusion/${name}`, baseBranch: "main", baseCommit: f.baseCommit });
  writeFileSync(join(ws.dir, "x.txt"), content);
  return ws;
}

/** Commit a candidate's exact patch in a controller-owned delivery clone, as `commit()` does. */
async function deliveryCommit(f: Fixture, ws: Workspace, name: string): Promise<{ dir: string; commit: string }> {
  const patchFile = join(f.root, `${name}.patch`);
  writeFileSync(patchFile, await binaryDiffAgainstBase(ws));
  const delivery = await prepareDeliveryClone(ws, join(f.root, `${name}-delivery`));
  return { dir: delivery.dir, commit: await commitApprovedPatch(delivery, patchFile, `deliver ${name}\n`) };
}

describe("approval fingerprints are lossless and versioned", () => {
  it("tells apart two non-UTF-8 candidates that shared one approval under lossy decoding, on every fingerprint surface", async () => {
    // The adversarial pair is distinct content with identical decoded text and identical abbreviated blob IDs.
    expect(CANDIDATE_A.equals(CANDIDATE_B)).toBe(false);
    expect(CANDIDATE_A.toString("utf8")).toBe(CANDIDATE_B.toString("utf8"));
    expect(blobId(CANDIDATE_A)).not.toBe(blobId(CANDIDATE_B));
    expect(blobId(CANDIDATE_A).slice(0, 7)).toBe(blobId(CANDIDATE_B).slice(0, 7));

    const f = fixture();
    const a = await candidate(f, "a", CANDIDATE_A);
    const b = await candidate(f, "b", CANDIDATE_B);

    // The vulnerability: the pre-fix scheme gives both candidates the same fingerprint, so an approval of A also approved B.
    expect(lossyLegacyFingerprint(a.dir, f.baseCommit)).toBe(lossyLegacyFingerprint(b.dir, f.baseCommit));

    const fa = await diffFingerprint(a);
    const fb = await diffFingerprint(b);
    expect(fa).toMatch(FP2);
    expect(fb).toMatch(FP2);
    expect(fa).not.toBe(fb);

    // Approval, the reviewer's view, the probe copy, the stored candidate and the delivered patch are all the same exact bytes.
    for (const [ws, fp] of [[a, fa], [b, fb]] as const) {
      const patch = await binaryDiffAgainstBase(ws);
      expect(approvalFingerprint(patch)).toBe(fp);
      expect((await stagedCandidate(ws)).fingerprint).toBe(fp);
      expect((await reviewView(ws)).fingerprint).toBe(fp);
      expect(await workTreeFingerprint(ws, ws.dir)).toBe(fp);
      const artifact = await stagedCandidateArtifact(ws);
      expect(artifact.patch.equals(patch)).toBe(true);
      expect(approvalFingerprint(artifact.patch)).toBe(fp);
      // The raw invalid bytes are in the patch; lossy decoding would have written EF BF BD instead.
      expect(patch.includes(ws === a ? CANDIDATE_A.subarray(0, 6) : CANDIDATE_B.subarray(0, 6))).toBe(true);
      expect(patch.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
    }
  });

  it("refuses an approval of one candidate for the other at commit and delivery, and delivers the approved bytes exactly", async () => {
    const f = fixture();
    const a = await candidate(f, "a", CANDIDATE_A);
    const b = await candidate(f, "b", CANDIDATE_B);
    const approvedA = (await stagedCandidate(a)).fingerprint;

    const deliveredA = await deliveryCommit(f, a, "a");
    const deliveredB = await deliveryCommit(f, b, "b");
    // commit() and deliver() accept a delivery commit only when its fingerprint equals the approval.
    expect(await commitFingerprint(deliveredA.dir, f.baseCommit, deliveredA.commit)).toBe(approvedA);
    expect(await commitFingerprint(deliveredB.dir, f.baseCommit, deliveredB.commit)).not.toBe(approvedA);
    // The pre-fix delivery check would have accepted B's commit under A's approval.
    expect(lossyLegacyFingerprint(deliveredB.dir, f.baseCommit, deliveredB.commit)).toBe(lossyLegacyFingerprint(deliveredA.dir, f.baseCommit, deliveredA.commit));

    const delivered = (dir: string, commit: string) => execFileSync("git", ["cat-file", "blob", `${commit}:x.txt`], { cwd: dir });
    expect(delivered(deliveredA.dir, deliveredA.commit).equals(CANDIDATE_A)).toBe(true);
    expect(delivered(deliveredB.dir, deliveredB.commit).equals(CANDIDATE_B)).toBe(true);
    expect(git(deliveredA.dir, "rev-parse", `${deliveredA.commit}:x.txt`)).toBe(blobId(CANDIDATE_A));
  });

  it("accepts only the current fingerprint format", () => {
    const hex = "ab".repeat(32);
    expect(isCurrentApprovalFingerprint(`fp2:sha256:${hex}`)).toBe(true);
    for (const value of [hex, `fp1:sha256:${hex}`, `FP2:sha256:${hex}`, `fp2:sha256:${hex.toUpperCase()}`, `fp2:sha256:${hex.slice(1)}`, `fp2:sha256:${hex}\n`, `fp2:sha1:${hex}`, "", undefined, null, 42]) {
      expect(isCurrentApprovalFingerprint(value)).toBe(false);
    }
  });
});

describe("legacy approvals fail closed and require a fresh review", () => {
  function approvedState(diffSha256: string): RunState {
    return {
      runId: "legacy", phase: "delivering", completedPhases: ["preparing", "planning", "coding", "verifying", "reviewing", "committing"],
      reviews: [{ round: 1, verdict: "revise", diffSha256: "1".repeat(64) }, { round: 2, verdict: "approve", diffSha256 }],
      approval: { tree: "t".repeat(40), diffSha256, round: 2, at: "2026-12-23T00:00:00.000Z" }, commit: "c".repeat(40),
    } as unknown as RunState;
  }

  it("discards a legacy approval and everything it unlocked, then re-enters at review without re-running the coder", () => {
    const state = approvedState("f".repeat(64));
    expect(invalidateLegacyApproval(state)).toBe(2);
    expect(state.approval).toBeUndefined();
    expect(state.commit).toBeUndefined();
    expect(state.completedPhases).toEqual(["preparing", "planning", "coding", "verifying"]);
    expect(state.phase).toBe("reviewing");
    expect(state.cursor).toEqual({ step: "review" });
    // The fresh review is a new sequence: legacy rounds do not count against its limit.
    expect(state.reviewBase).toBe(2);
    expect(state.reviews).toHaveLength(2);
  });

  it("never migrates: malformed and foreign-version approvals are discarded the same way", () => {
    for (const value of [`fp1:sha256:${"0".repeat(64)}`, "fp2:sha256:short", "", "sha256:" + "0".repeat(64)]) {
      const state = approvedState(value);
      expect(invalidateLegacyApproval(state)).toBe(2);
      expect(state.approval).toBeUndefined();
    }
  });

  it("keeps a current-format approval and an unapproved run unchanged", () => {
    const current = approvedState(`fp2:sha256:${"0".repeat(64)}`);
    const before = structuredClone(current);
    expect(invalidateLegacyApproval(current)).toBeUndefined();
    expect(current).toEqual(before);

    const unapproved = approvedState("f".repeat(64));
    unapproved.approval = undefined;
    const snapshot = structuredClone(unapproved);
    expect(invalidateLegacyApproval(unapproved)).toBeUndefined();
    expect(unapproved).toEqual(snapshot);
  });
});
