/**
 * FNXC:AutonomousRunScope 2026-12-23-09:44:
 * Controlled scope expansion (scope-policy.ts): operator-explicit paths, grantable paths and refused paths stay distinct; protected paths, operator deny paths and the cap are hard bounds; without an envelope nothing changes.
 * The gate cases use real Git trees through checkSourceTree / sourceScopeViolations, the same gate approval, commit and the delivery clone use.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertScope, checkSourceTree, sourceScopeViolations, type SourceScope } from "../source-scope.js";
import { assertExpansion, classifyViolations, describeExpansion, effectiveChanges, isProtectedPath, type ScopeExpansion } from "../scope-policy.js";
import { codingPrompt, scopeRepairPrompt, type Plan } from "../prompts.js";
import type { Workspace } from "../workspace.js";

const BASE = { "src/app.js": "module.exports = 1;\n", "src/store.js": "module.exports = {};\n", "lib/util.js": "exports.u = 1;\n", "protected/oracle.txt": "frozen answer 42\n" };
const v = (path: string, kind = "unauthorized-path") => ({ path, kind });
const baseFiles = Object.keys(BASE).sort();

describe("classifyViolations", () => {
  const env: ScopeExpansion = { paths: ["src/", "lib/util.js"], maxFiles: 3, deny: ["src/secret/"] };

  it("grants nothing and refuses everything without an envelope", () => {
    const violations = [v("src/new.js"), v("src/app.js", "mode")];
    expect(classifyViolations(undefined, baseFiles, [], violations)).toEqual({ grants: [], refused: violations });
  });

  it("grants unauthorized paths inside the envelope with the action implied by the base, and marks planned ones as anticipated", () => {
    const r = classifyViolations(env, baseFiles, [], [v("src/new.js"), v("src/store.js"), v("lib/util.js")], ["src/store.js"]);
    expect(r.refused).toEqual([]);
    expect(r.grants).toEqual([
      { path: "src/new.js", action: "A", anticipated: false },
      { path: "src/store.js", action: "M", anticipated: true },
      { path: "lib/util.js", action: "M", anticipated: false },
    ]);
  });

  it("refuses paths outside the envelope, under deny, protected, or a prefix match that is not a directory boundary", () => {
    const wide: ScopeExpansion = { paths: ["src/", "lib/util.js", ".github/"], maxFiles: 10, deny: ["src/secret/"] };
    const outside = [v("docs/x.md"), v("src/secret/key.js"), v("src/.github/workflows/ci.yml"), v("lib/util.js.bak"), v("srcx/a.js"), v("src/node_modules/x/index.js")];
    const r = classifyViolations(wide, baseFiles, [], outside);
    expect(r.grants.map(g => g.path)).toEqual([]);
    expect(r.refused).toEqual(outside);
  });

  it("never grants a non-path violation: wrong action on an explicit operator path, deletion, mode, copy, binary", () => {
    const kinds = ["wrong-action", "deleted", "mode", "copy", "binary"].map(k => v("src/app.js", k));
    expect(classifyViolations(env, baseFiles, [], kinds)).toEqual({ grants: [], refused: kinds });
  });

  it("honours the permitted actions", () => {
    const createOnly: ScopeExpansion = { paths: ["src/"], actions: ["A"], maxFiles: 5 };
    const r = classifyViolations(createOnly, baseFiles, [], [v("src/store.js"), v("src/new.js")]);
    expect(r.grants.map(g => g.path)).toEqual(["src/new.js"]);
    expect(r.refused).toEqual([v("src/store.js")]);
  });

  it("is a hard cap across the whole run, counting earlier grants, in tree order", () => {
    const prior = [{ path: "src/a.js", action: "A" as const, anticipated: false }, { path: "src/b.js", action: "A" as const, anticipated: false }];
    const r = classifyViolations(env, baseFiles, prior, [v("src/c.js"), v("src/d.js")]);
    expect(r.grants.map(g => g.path)).toEqual(["src/c.js"]);
    expect(r.refused).toEqual([v("src/d.js")]);
    expect(classifyViolations(env, baseFiles, [...prior, ...r.grants], [v("src/d.js")]).grants).toEqual([]);
  });
});

describe("effectiveChanges", () => {
  it("merges grants under explicit operator entries, which always win", () => {
    expect(effectiveChanges({ "src/app.js": "M" }, [{ path: "src/app.js", action: "A", anticipated: false }, { path: "src/n.js", action: "A", anticipated: true }]))
      .toEqual({ "src/app.js": "M", "src/n.js": "A" });
    expect(effectiveChanges({ "src/app.js": "M" })).toEqual({ "src/app.js": "M" });
  });
});

describe("assertExpansion / assertScope", () => {
  it("accepts a well-formed envelope and an absent one", () => {
    expect(() => assertExpansion(undefined)).not.toThrow();
    expect(() => assertExpansion({ paths: ["src/", "README.md"], actions: ["A"], maxFiles: 1, deny: ["src/x/"] })).not.toThrow();
  });

  it.each([
    ["empty paths", { paths: [], maxFiles: 1 }],
    ["traversal", { paths: ["../"], maxFiles: 1 }],
    ["dot-git", { paths: [".git/"], maxFiles: 1 }],
    ["protected CI prefix", { paths: [".github/"], maxFiles: 1 }],
    ["generated prefix", { paths: ["node_modules/"], maxFiles: 1 }],
    ["glob", { paths: ["src/*"], maxFiles: 1 }],
    ["zero cap", { paths: ["src/"], maxFiles: 0 }],
    ["cap above limit", { paths: ["src/"], maxFiles: 201 }],
    ["fractional cap", { paths: ["src/"], maxFiles: 1.5 }],
    ["unknown key", { paths: ["src/"], maxFiles: 1, allowDelete: true }],
    ["bad action", { paths: ["src/"], maxFiles: 1, actions: ["D"] }],
    ["empty actions", { paths: ["src/"], maxFiles: 1, actions: [] }],
    ["array", [["src/"]]],
  ])("refuses an envelope with %s", (_name, e) => {
    expect(() => assertExpansion(e)).toThrow("invalid operator scope expansion");
  });

  it("protected-path rule is shared with the explicit operator map", () => {
    for (const p of [".github/workflows/ci.yml", "a/.gitmodules", "Jenkinsfile", "node_modules/x/index.js"]) expect(isProtectedPath(p)).toBe(true);
    expect(isProtectedPath("src/app.js")).toBe(false);
  });
});

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-scope-policy-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(BASE)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  const tree = (files: Record<string, string>) => {
    git("read-tree", baseCommit);
    for (const [path, content] of Object.entries(files)) {
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: content, encoding: "utf8" }).trim();
      execFileSync("git", ["update-index", "-z", "--add", "--index-info"], { cwd: dir, input: `100644 ${blob}\t${path}\0` });
    }
    return git("write-tree");
  };
  const ws = { dir, baseCommit } as Workspace;
  const scope: SourceScope = { task: "t", baseCommit, baseFiles, changes: { "src/app.js": "M" }, expansion: { paths: ["src/"], maxFiles: 2 } };
  return { ws, scope, tree };
}

describe("delivery gate with grants (real Git trees)", () => {
  it("assertScope validates the envelope and still accepts a scope without one", () => {
    const { ws, scope } = repo();
    expect(() => assertScope(scope, ws, "t")).not.toThrow();
    const { expansion: _omit, ...plain } = scope;
    expect(() => assertScope(plain, ws, "t")).not.toThrow();
    expect(() => assertScope({ ...scope, expansion: { paths: [".github/"], maxFiles: 1 } }, ws, "t")).toThrow("invalid operator scope expansion");
  });

  it("the operator scope alone refuses a dependency edit; the same tree passes once that path is granted", async () => {
    const { ws, scope, tree } = repo();
    const t = tree({ "src/app.js": "module.exports = require('./store').v;\n", "src/store.js": "module.exports = { v: 2 };\n" });
    await expect(checkSourceTree(ws, scope, t)).rejects.toThrow("unauthorized change, copy or mode at src/store.js");
    const found = await sourceScopeViolations(ws, scope, t);
    const { grants, refused } = classifyViolations(scope.expansion, scope.baseFiles, [], found);
    expect(refused).toEqual([]);
    expect(grants).toEqual([{ path: "src/store.js", action: "M", anticipated: false }]);
    await expect(checkSourceTree(ws, { ...scope, changes: effectiveChanges(scope.changes, grants) }, t)).resolves.toBe(t);
  });

  it("a granted path still cannot carry a copy of protected base content", async () => {
    const { ws, scope, tree } = repo();
    const t = tree({ "src/app.js": "x\n", "src/leak.txt": BASE["protected/oracle.txt"] });
    const found = await sourceScopeViolations(ws, scope, t);
    const { grants } = classifyViolations(scope.expansion, scope.baseFiles, [], found);
    expect(grants.map(g => g.path)).toEqual(["src/leak.txt"]);
    await expect(checkSourceTree(ws, { ...scope, changes: effectiveChanges(scope.changes, grants) }, t)).rejects.toThrow("unauthorized change, copy or mode at src/leak.txt");
  });

  it("outside the envelope the gate refuses exactly as before", async () => {
    const { ws, scope, tree } = repo();
    const t = tree({ "src/app.js": "x\n", "lib/util.js": "exports.u = 2;\n" });
    const { grants, refused } = classifyViolations(scope.expansion, scope.baseFiles, [], await sourceScopeViolations(ws, scope, t));
    expect(grants).toEqual([]);
    expect(refused).toEqual([{ path: "lib/util.js", kind: "unauthorized-path" }]);
    await expect(checkSourceTree(ws, scope, t)).rejects.toThrow("unauthorized change, copy or mode at lib/util.js");
  });
});

describe("prompts", () => {
  const plan: Plan = { title: "t", summary: "s", steps: [], files: [], acceptanceCriteria: [], raw: "" };
  const note = describeExpansion({ paths: ["src/"], maxFiles: 2, deny: ["src/secret/"] }, [{ path: "src/a.js", action: "A", anticipated: false }]);

  it("describes the envelope, the deny list and the grants so far", () => {
    expect(note).toContain("up to 2 additional file(s) (A/M) under: src/.");
    expect(note).toContain("Never under: src/secret/.");
    expect(note).toContain("1 granted so far.");
    expect(describeExpansion(undefined)).toBe("");
  });

  it("without an envelope the coder and repair prompts are unchanged", () => {
    const permitted = { "src/app.js": "M" as const };
    expect(codingPrompt("task", plan, "npm test", false, undefined, permitted, "")).toBe(codingPrompt("task", plan, "npm test", false, undefined, permitted));
    expect(codingPrompt("task", plan, "npm test", false, undefined, permitted)).toContain("this list will not be extended");
    expect(scopeRepairPrompt([v("x.js")], permitted, undefined, "")).toBe(scopeRepairPrompt([v("x.js")], permitted));
  });

  it("with an envelope the coder learns it and the repair names the expansion limit", () => {
    const permitted = { "src/app.js": "M" as const };
    const coding = codingPrompt("task", plan, "npm test", false, undefined, permitted, note);
    expect(coding).toContain("unless the controlled expansion below grants it");
    expect(coding).toContain(note);
    expect(coding).not.toContain("this list will not be extended");
    const repair = scopeRepairPrompt([v("docs/x.md")], permitted, undefined, note);
    expect(repair).toContain("outside what the controlled expansion can grant");
    expect(repair).toContain(note);
  });
});
