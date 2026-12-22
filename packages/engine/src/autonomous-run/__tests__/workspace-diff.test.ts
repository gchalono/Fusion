/**
 * FNXC:AutonomousRunStagnation 2026-12-21-09:54:
 * The candidate diff decides approval fingerprints, stagnation and the committed changes.patch, so it must cover the whole change: an edit to an early file in a large diff, or to a binary file, must change the fingerprint.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffAgainstBase, diffFingerprint, type Workspace } from "../workspace.js";

function workspace(): Workspace {
  const dir = mkdtempSync(join(tmpdir(), "fusion-diff-"));
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, "z.txt"), "z\n");
  writeFileSync(join(dir, "img.bin"), Buffer.from([0, 1, 2, 3, 0]));
  run("add", "-A");
  run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  const baseCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, repo: dir, baseBranch: "main", branch: "main", remoteWasEmpty: false, baseCommit };
}

describe("candidate diff", () => {
  it("returns the whole diff of a large change, not only its tail", async () => {
    const ws = workspace();
    writeFileSync(join(ws.dir, "a.txt"), "EARLY-EDIT\n");
    writeFileSync(join(ws.dir, "z.txt"), "x".repeat(100_000) + "\n");
    const diff = await diffAgainstBase(ws);
    expect(diff).toContain("EARLY-EDIT");
    expect(diff).not.toContain("earlier characters omitted");
  });

  it("changes the fingerprint for an early edit in a large diff and for a binary edit", async () => {
    const ws = workspace();
    writeFileSync(join(ws.dir, "z.txt"), "x".repeat(100_000) + "\n");
    const before = await diffFingerprint(ws);
    writeFileSync(join(ws.dir, "a.txt"), "changed\n");
    const afterText = await diffFingerprint(ws);
    expect(afterText).not.toBe(before);
    writeFileSync(join(ws.dir, "img.bin"), Buffer.from([0, 9, 9, 9, 0]));
    const afterBinary = await diffFingerprint(ws);
    writeFileSync(join(ws.dir, "img.bin"), Buffer.from([0, 8, 8, 8, 0]));
    expect(await diffFingerprint(ws)).not.toBe(afterBinary);
    expect(await diffFingerprint(ws)).toBe(await diffFingerprint(ws));
  });
});
