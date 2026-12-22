/**
 * FNXC:AutonomousRunIsolation 2026-12-21-12:15:
 * Base checkouts are written and checked by a controller-owned private git dir: they carry no .git, and any change (edited, removed, added or ignored file, planted .git) is detected.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedFiles, objectsDirOf, snapshotBase, treeMatchesBase, type Workspace } from "../workspace.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "fusion-private-git-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), "*.pyc\n");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "b.txt"), "b\n");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return { dir, base: git(dir, "rev-parse", "HEAD") };
}

describe("base checkouts", () => {
  it("are plain checkouts that match the base until anything changes", async () => {
    const { dir, base } = repo();
    const objects = objectsDirOf({ dir });
    const tampers: Array<[string, (d: string) => void]> = [
      ["edited", (d) => writeFileSync(join(d, "a.txt"), "x\n")],
      ["removed", (d) => rmSync(join(d, "sub", "b.txt"))],
      ["added", (d) => writeFileSync(join(d, "new.txt"), "n\n")],
      ["ignored", (d) => writeFileSync(join(d, "sub", "c.pyc"), "p")],
      ["planted .git", (d) => { mkdirSync(join(d, ".git")); writeFileSync(join(d, ".git", "config"), "[core]\n\tfsmonitor = touch /tmp/x\n"); }],
    ];
    for (const [name, tamper] of tampers) {
      const dest = join(mkdtempSync(join(tmpdir(), "fusion-private-git-snap-")), "base");
      await snapshotBase(objects, base, dest);
      expect(existsSync(join(dest, ".git")), name).toBe(false);
      expect(existsSync(join(dest, "sub", "b.txt")), name).toBe(true);
      expect(await treeMatchesBase(objects, dest, base), name).toBe(true);
      tamper(dest);
      expect(await treeMatchesBase(objects, dest, base), name).toBe(false);
      // Reusing a tampered checkout rebuilds it.
      await snapshotBase(objects, base, dest);
      expect(await treeMatchesBase(objects, dest, base), name).toBe(true);
    }
  });

  it("lists changed files without reading the workspace index or excludes", async () => {
    const { dir, base } = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    git(dir, "update-index", "--assume-unchanged", "a.txt");
    writeFileSync(join(dir, "hidden.txt"), "h\n");
    writeFileSync(join(dir, ".git", "info", "exclude"), "hidden.txt\n");
    writeFileSync(join(dir, "skip.pyc"), "ignored by the tree's own .gitignore\n");
    const ws = { dir, baseCommit: base } as Workspace;
    expect((await changedFiles(ws)).sort()).toEqual(["a.txt", "hidden.txt"]);
  });
});
