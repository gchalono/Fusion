/**
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * Every generated candidate must survive a publication failure, and every approved candidate must be deliverable later from its preserved artifact alone.
 * These scenarios use only runtime-owned seams (exact-base acquisition, candidate store, branch push) and real Git, so they do not depend on reviewer behavior.
 * Reconstruction must be byte-exact for every change surface Git records: UTF-8 and non-UTF-8 text, CRLF, binary, deletion, mode change, symlink, empty file, unusual file names and untracked directories.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { persistCandidateSnapshot, type CandidateSnapshot } from "../candidate-store.js";
import { prepareWorkspace, pushBranch, type Workspace } from "../workspace.js";

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const ident = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

const LATIN1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x6e, 0x61, 0xef, 0x76, 0x65, 0x0a]); // "café\nnaïve\n" in ISO-8859-1: valid text to Git, invalid UTF-8.
const LATIN1_BASE = Buffer.from([0x6f, 0x6c, 0x64, 0xe0, 0x0a]);
const CRLF = "line one\r\nline two\r\n";

interface Fixture { root: string; remote: string; baseCommit: string; baseTreeSha: string }

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "fusion-candidate-publication-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "--initial-branch=main", remote);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "text.txt"), "base text\n");
  writeFileSync(join(seed, "legacy.txt"), LATIN1_BASE);
  writeFileSync(join(seed, "remove-me.txt"), "deleted by the candidate\n");
  writeFileSync(join(seed, "script.sh"), "#!/bin/sh\necho hi\n");
  writeFileSync(join(seed, "base.bin"), Buffer.from([0, 1, 2, 127, 128, 255]));
  git(seed, "add", "-A");
  git(seed, ...ident, "commit", "-q", "-m", "base");
  git(seed, "push", "-q", remote, "main");
  return { root, remote, baseCommit: git(seed, "rev-parse", "HEAD"), baseTreeSha: git(seed, "rev-parse", "HEAD^{tree}") };
}

/** Apply every change surface the candidate store must preserve. */
function mutate(dir: string): void {
  writeFileSync(join(dir, "text.txt"), "candidate text ✓\n");
  writeFileSync(join(dir, "legacy.txt"), LATIN1);
  writeFileSync(join(dir, "crlf.txt"), CRLF);
  unlinkSync(join(dir, "remove-me.txt"));
  chmodSync(join(dir, "script.sh"), 0o755);
  symlinkSync("text.txt", join(dir, "link-to-text"));
  writeFileSync(join(dir, "empty.txt"), "");
  writeFileSync(join(dir, "name with spaces – ünïcode.txt"), "odd name\n");
  writeFileSync(join(dir, "base.bin"), Buffer.from([255, 128, 127, 2, 1, 0]));
  mkdirSync(join(dir, "nested", "deeper"), { recursive: true });
  writeFileSync(join(dir, "nested", "deeper", "new.bin"), Buffer.from([0, 255, 42, 10, 13, 128]));
}

async function snapshot(runDir: string, workspace: Workspace, extra: Partial<Parameters<typeof persistCandidateSnapshot>[0]> = {}): Promise<CandidateSnapshot> {
  return persistCandidateSnapshot({
    runDir, runId: "run-publication", task: "preserve every change surface", arm: "fusion", createdAt: "2026-12-23T00:00:00.000Z", phase: "delivering",
    models: { planner: "replay/test", coder: "replay/test", reviewer: "replay/test" }, modelConfig: { verifyCommand: "true" },
    workspace, disposition: "failed",
    verification: [{ command: "true", exitCode: 0, timedOut: false, passed: true }],
    reviews: [{ round: 1, verdict: "approve", summary: "approved" }],
    ...extra,
  });
}

/** Rebuild the candidate from the pinned base and the preserved patch only; returns the reconstructed checkout. */
function reconstruct(f: Fixture, patchPath: string, name: string): string {
  const dir = join(f.root, name);
  git(f.root, "clone", "-q", f.remote, dir);
  git(dir, "checkout", "-q", "--detach", f.baseCommit);
  execFileSync("git", ["apply", "--binary", "--whitespace=nowarn", patchPath], { cwd: dir, stdio: "pipe" });
  git(dir, "add", "-A", "--", ".");
  return dir;
}

function expectAllSurfaces(dir: string): void {
  expect(readFileSync(join(dir, "text.txt"), "utf8")).toBe("candidate text ✓\n");
  expect(readFileSync(join(dir, "legacy.txt"))).toEqual(LATIN1);
  expect(readFileSync(join(dir, "crlf.txt"))).toEqual(Buffer.from(CRLF));
  expect(() => lstatSync(join(dir, "remove-me.txt"))).toThrow();
  expect(statSync(join(dir, "script.sh")).mode & 0o111).not.toBe(0);
  expect(lstatSync(join(dir, "link-to-text")).isSymbolicLink()).toBe(true);
  expect(readlinkSync(join(dir, "link-to-text"))).toBe("text.txt");
  expect(readFileSync(join(dir, "empty.txt"))).toEqual(Buffer.alloc(0));
  expect(readFileSync(join(dir, "name with spaces – ünïcode.txt"), "utf8")).toBe("odd name\n");
  expect(readFileSync(join(dir, "base.bin"))).toEqual(Buffer.from([255, 128, 127, 2, 1, 0]));
  expect(readFileSync(join(dir, "nested", "deeper", "new.bin"))).toEqual(Buffer.from([0, 255, 42, 10, 13, 128]));
}

describe("candidate reconstruction is byte-exact across every change surface", () => {
  it("reproduces the candidate tree ID, and the stored patch bytes match their content address", async () => {
    const f = fixture();
    const runDir = join(f.root, "run");
    mkdirSync(runDir);
    const workspace = await prepareWorkspace({ repo: f.remote, dir: join(f.root, "ws"), branch: "fusion/surfaces", baseBranch: "main", baseCommit: f.baseCommit });
    mutate(workspace.dir);
    const snap = await snapshot(runDir, workspace);

    const stored = readFileSync(snap.patchPath!);
    expect(createHash("sha256").update(stored).digest("hex")).toBe(snap.patchSha256);
    expect(stored.length).toBe(snap.patchSizeBytes);
    expect(readFileSync(join(runDir, "candidate.patch"))).toEqual(stored);
    // The raw ISO-8859-1 byte 0xE9 survives; UTF-8 decoding would have replaced it with EF BF BD.
    expect(stored.includes(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe(true);
    expect(stored.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);

    const rebuilt = reconstruct(f, snap.patchPath!, "rebuilt");
    expect(git(rebuilt, "write-tree")).toBe(snap.candidateTreeSha);
    expect(snap.baseTreeSha).toBe(f.baseTreeSha);
    expectAllSurfaces(rebuilt);
  });

  it("produces the same content address for the same tree and a different one when only non-UTF-8 bytes differ", async () => {
    const f = fixture();
    const workspace = await prepareWorkspace({ repo: f.remote, dir: join(f.root, "ws"), branch: "fusion/addr", baseBranch: "main", baseCommit: f.baseCommit });
    const runA = join(f.root, "a");
    const runB = join(f.root, "b");
    const runC = join(f.root, "c");
    for (const d of [runA, runB, runC]) mkdirSync(d);
    writeFileSync(join(workspace.dir, "legacy.txt"), Buffer.from([0x78, 0xe9, 0x0a]));
    const a = await snapshot(runA, workspace);
    const b = await snapshot(runB, workspace);
    writeFileSync(join(workspace.dir, "legacy.txt"), Buffer.from([0x78, 0xe8, 0x0a]));
    const c = await snapshot(runC, workspace);
    expect(b.patchSha256).toBe(a.patchSha256);
    expect(b.candidateTreeSha).toBe(a.candidateTreeSha);
    expect(c.patchSha256).not.toBe(a.patchSha256);
    expect(c.candidateTreeSha).not.toBe(a.candidateTreeSha);
  });
});

describe("publication rejection never loses the candidate", () => {
  it("preserves an approved candidate whose push is rejected, then re-delivers the exact tree from the preserved patch alone", async () => {
    const f = fixture();
    const hook = join(f.remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'refusing to allow a token without workflow scope' >&2\nexit 1\n");
    chmodSync(hook, 0o755);

    const runDir = join(f.root, "run");
    mkdirSync(runDir);
    const workspace = await prepareWorkspace({ repo: f.remote, dir: join(f.root, "ws"), branch: "fusion/rejected", baseBranch: "main", baseCommit: f.baseCommit });
    mutate(workspace.dir);
    git(workspace.dir, "add", "-A");
    git(workspace.dir, ...ident, "commit", "-q", "-m", "candidate");
    const commit = git(workspace.dir, "rev-parse", "HEAD");

    const rejection = await pushBranch(workspace, commit, false).then(() => undefined, (error: unknown) => error as Error);
    expect(rejection?.message).toContain("refusing to allow a token without workflow scope");
    expect(git(f.remote, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");

    const approval = { diffSha256: `fp2:sha256:${"a".repeat(64)}`, round: 1, at: "2026-12-23T00:00:01.000Z" };
    const snap = await snapshot(runDir, workspace, {
      commit, approval,
      delivery: { status: "failed", requested: { push: true, pr: true, draftPr: false }, branch: workspace.branch, baseBranch: "main", error: rejection!.message.slice(0, 500) },
    });
    const manifest = JSON.parse(readFileSync(join(runDir, "candidate.json"), "utf8")) as CandidateSnapshot;
    expect(manifest).toMatchObject({
      schemaVersion: 2, disposition: "failed", accepted: false, approved: true, approval, commit,
      baseCommit: f.baseCommit, baseTreeSha: f.baseTreeSha, candidateTreeSha: snap.candidateTreeSha,
      delivery: { status: "failed", requested: { push: true, pr: true, draftPr: false }, branch: "fusion/rejected" },
    });
    expect(manifest.delivery!.error).toContain("workflow scope");
    // The run commit's tree is the candidate tree the manifest names.
    expect(git(workspace.dir, "rev-parse", `${commit}^{tree}`)).toBe(snap.candidateTreeSha);

    // The workspace (and its unpushed commit) is lost with the runner; only the run directory survives.
    rmSync(workspace.dir, { recursive: true, force: true });
    unlinkSync(hook);

    const redelivery = reconstruct(f, manifest.patchPath!, "redelivery");
    expect(git(redelivery, "write-tree")).toBe(manifest.candidateTreeSha);
    git(redelivery, ...ident, "commit", "-q", "-m", "re-deliver preserved candidate");
    const redelivered = git(redelivery, "rev-parse", "HEAD");
    const redeliveryWs: Workspace = { ...workspace, dir: redelivery };
    await pushBranch(redeliveryWs, redelivered, false);
    expect(git(f.remote, "rev-parse", `refs/heads/${workspace.branch}^{tree}`)).toBe(manifest.candidateTreeSha);
    expect(git(f.remote, "rev-parse", `refs/heads/${workspace.branch}^`)).toBe(f.baseCommit);
    expectAllSurfaces(redelivery);
  });

  it("records interrupted candidates as resumable (no exit code) and keeps the latest bytes", async () => {
    const f = fixture();
    const runDir = join(f.root, "run");
    mkdirSync(runDir);
    const workspace = await prepareWorkspace({ repo: f.remote, dir: join(f.root, "ws"), branch: "fusion/interrupted", baseBranch: "main", baseCommit: f.baseCommit });
    writeFileSync(join(workspace.dir, "text.txt"), "first edit\n");
    const first = await snapshot(runDir, workspace, { disposition: "in_progress", phase: "coding" });
    writeFileSync(join(workspace.dir, "text.txt"), "edit made just before SIGTERM\n");
    const interrupted = await snapshot(runDir, workspace, { disposition: "interrupted", phase: "coding", interrupted: { signal: "SIGTERM", at: "2026-12-23T00:00:02.000Z" } });
    expect(interrupted.patchSha256).not.toBe(first.patchSha256);
    expect(JSON.parse(readFileSync(join(runDir, "candidate.json"), "utf8"))).toMatchObject({ disposition: "interrupted", runExitCode: null, accepted: false, approved: false, interrupted: { signal: "SIGTERM" }, patchSha256: interrupted.patchSha256 });
    // Superseded snapshots stay content-addressed and intact.
    expect(createHash("sha256").update(readFileSync(first.patchPath!)).digest("hex")).toBe(first.patchSha256);
    const rebuilt = reconstruct(f, interrupted.patchPath!, "rebuilt");
    expect(readFileSync(join(rebuilt, "text.txt"), "utf8")).toBe("edit made just before SIGTERM\n");
  });
});
