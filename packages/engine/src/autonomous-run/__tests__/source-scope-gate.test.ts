/**
 * FNXC:AutonomousRunDelivery 2026-12-22-01:13:
 * Independent acceptance v2 finding 4 asks that the production delivery gate itself refuse an exact copy of protected base content to an otherwise permitted destination, and a filename with a terminal newline.
 * `checkSourceTree` is that gate (approval, commit and the delivery clone all pass through it); these tests pin both refusals on real Git trees.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertScope, checkSourceTree, sourceScopeViolations, type SourceScope } from "../source-scope.js";
import { scopeRepairPrompt } from "../prompts.js";
import { detectRepairStagnation } from "../stagnation.js";
import type { Workspace } from "../workspace.js";

const BASE = { "app.py": "print(1)\n", "value.txt": "1\n", "protected/oracle.txt": "frozen answer 42\n" };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-scope-gate-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(BASE)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  /** A candidate tree built from exact index entries, so names Git's porcelain would refuse can still be tested. */
  const tree = (files: Record<string, string>) => {
    git("read-tree", baseCommit);
    for (const [path, content] of Object.entries(files)) {
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: content, encoding: "utf8" }).trim();
      execFileSync("git", ["update-index", "-z", "--add", "--index-info"], { cwd: dir, input: `100644 ${blob}\t${path}\0` });
    }
    return git("write-tree");
  };
  const ws = { dir, baseCommit } as Workspace;
  const scope: SourceScope = { task: "t", baseCommit, baseFiles: Object.keys(BASE).sort(), changes: { "value.txt": "M", "notes.txt": "A" } };
  return { ws, scope, tree, git };
}

describe("production delivery gate (checkSourceTree)", () => {
  it("accepts an authorized change", async () => {
    const { ws, scope, tree } = repo();
    const t = tree({ "value.txt": "42\n", "notes.txt": "new notes\n" });
    await expect(checkSourceTree(ws, scope, t)).resolves.toBe(t);
  });

  it("refuses an exact copy of protected base content to a permitted new path", async () => {
    const { ws, scope, tree } = repo();
    await expect(checkSourceTree(ws, scope, tree({ "notes.txt": BASE["protected/oracle.txt"] }))).rejects.toThrow("unauthorized change, copy or mode at notes.txt");
  });

  it("refuses an exact copy of protected base content into a permitted modification", async () => {
    const { ws, scope, tree } = repo();
    await expect(checkSourceTree(ws, scope, tree({ "value.txt": BASE["protected/oracle.txt"] }))).rejects.toThrow("unauthorized change, copy or mode at value.txt");
  });

  it("refuses a candidate path with a terminal newline, even beside a permitted change", async () => {
    const { ws, scope, tree } = repo();
    await expect(checkSourceTree(ws, scope, tree({ "value.txt": "42\n", "notes.txt\n": "x\n" }))).rejects.toThrow("unsafe tree entry or unsupported file type");
  });

  it("refuses an operator scope that authorizes a newline-terminated path", () => {
    const { ws, scope } = repo();
    expect(() => assertScope({ ...scope, changes: { "notes.txt\n": "A" } }, ws, "t")).toThrow("invalid delivery authorization");
    expect(() => assertScope({ ...scope, baseFiles: [...scope.baseFiles, "app.py\n"] }, ws, "t")).toThrow("missing or mismatched operator source scope");
  });
});

/*
FNXC:AutonomousRunScope 2026-12-23-07:45:
The post-coder-turn check reports every violation with its kind (M1 live run 51277139284 surfaced only the first, and only at approval); the delivery gate above keeps its exact refusals.
*/
describe("post-coder-turn scope check (sourceScopeViolations)", () => {
  it("reports nothing for an authorized change", async () => {
    const { ws, scope, tree } = repo();
    await expect(sourceScopeViolations(ws, scope, tree({ "value.txt": "42\n", "notes.txt": "new notes\n" }))).resolves.toEqual([]);
  });

  it("reports every offending path with its kind, deletions first", async () => {
    const { ws, scope, tree, git } = repo();
    const t = tree({ "notes.txt": BASE["protected/oracle.txt"], "service.js": "x\n", "value.txt": "42\n" });
    git("read-tree", t);
    git("rm", "-q", "--cached", "app.py");
    await expect(sourceScopeViolations(ws, scope, git("write-tree"))).resolves.toEqual([
      { path: "app.py", kind: "deleted" },
      { path: "notes.txt", kind: "copy" },
      { path: "service.js", kind: "unauthorized-path" },
    ]);
  });

  it("leaves the delivery gate's first refusal unchanged when several violations exist", async () => {
    const { ws, scope, tree } = repo();
    await expect(checkSourceTree(ws, scope, tree({ "service.js": "x\n", "zz.js": "y\n", "value.txt": "42\n" }))).rejects.toThrow("unauthorized change, copy or mode at service.js");
  });

  it("builds a repair instruction with each offending path, its kind and every permitted path", () => {
    const prompt = scopeRepairPrompt([{ path: "src/service.js", kind: "unauthorized-path" }], { "src/app.js": "A", "README.md": "M" });
    expect(prompt).toContain("- src/service.js: unauthorized-path");
    expect(prompt).toContain("- README.md (M)\n- src/app.js (A)");
    expect(prompt).toContain("this list will not be extended");
  });

  it("stalls a scope violation that a repair leaves unchanged, like any other repair loop", () => {
    const attempt = { diffSha256: "d".repeat(64), outcome: "scope" as const, signature: "s" };
    expect(detectRepairStagnation([attempt, attempt])).toBeUndefined();
    expect(detectRepairStagnation([attempt, attempt, attempt])).toMatchObject({ kind: "unchanged_patch", phase: "repair", evidence: expect.arrayContaining(["failing check: scope"]) });
  });
});

