/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:22:
 * Execution provenance and the Fusion resolution preflight.
 * The cross-worktree cases reproduce the failure observed 2026-12-21: a linked worktree whose packages/cli/node_modules/@fusion/engine pointed into another checkout of the same repository, so commands silently ran the wrong engine.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resumeDisposition, runAutonomousTask } from "../pipeline.js";
import { checkFusionResolution, collectProvenance, commitTrailers, findCheckout, fusionPreflight, sanitizeRepo, type EngineBuildStamp } from "../provenance.js";

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** A Fusion-shaped git checkout with packages/cli and packages/engine, plus a linked worktree of it. */
function fusionCheckoutWithWorktree(): { main: string; worktree: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fusion-provenance-")));
  const main = join(root, "main");
  mkdirSync(join(main, "packages", "cli"), { recursive: true });
  mkdirSync(join(main, "packages", "engine", "src"), { recursive: true });
  writeFileSync(join(main, "package.json"), JSON.stringify({ name: "fusion-root", packageManager: "pnpm@10.33.0" }));
  writeFileSync(join(main, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(main, "packages", "cli", "package.json"), JSON.stringify({ name: "@runfusion/fusion", version: "9.9.9" }));
  writeFileSync(join(main, "packages", "engine", "package.json"), JSON.stringify({ name: "@fusion/engine", version: "9.9.9" }));
  writeFileSync(join(main, "packages", "engine", "src", "index.ts"), "export {};\n");
  writeFileSync(join(main, ".gitignore"), "node_modules\n");
  sh(main, "init", "-q", "-b", "main");
  sh(main, "add", "-A");
  sh(main, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  const worktree = join(root, "wt");
  sh(main, "worktree", "add", "-q", "-b", "feature", worktree);
  return { main, worktree };
}

function linkEngine(cliCheckout: string, engineCheckout: string): void {
  const scope = join(cliCheckout, "packages", "cli", "node_modules", "@fusion");
  mkdirSync(scope, { recursive: true });
  symlinkSync(join(engineCheckout, "packages", "engine"), join(scope, "engine"));
}

describe("checkout identity", () => {
  it("tells a linked worktree from its main checkout and shares the common git directory", () => {
    const { main, worktree } = fusionCheckoutWithWorktree();
    const a = findCheckout(join(main, "packages", "cli"))!;
    const b = findCheckout(join(worktree, "packages", "cli"))!;
    expect(a).toMatchObject({ root: main, worktree: false });
    expect(b).toMatchObject({ root: worktree, worktree: true });
    expect(b.commonDir).toBe(a.commonDir);
  });
});

describe("Fusion resolution preflight", () => {
  it("refuses a worktree whose CLI resolves @fusion/engine from the main checkout (the observed failure)", () => {
    const { main, worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, main);
    const { problems } = checkFusionResolution({ cliPackageDir: join(worktree, "packages", "cli"), engineSourceFile: join(worktree, "packages", "engine", "src", "index.ts") });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@fusion/engine resolves to");
    expect(problems[0]).toContain(join(main, "packages", "engine"));
  });

  it("refuses the reverse direction: the main checkout's CLI resolving into a worktree", () => {
    const { main, worktree } = fusionCheckoutWithWorktree();
    linkEngine(main, worktree);
    expect(checkFusionResolution({ cliPackageDir: join(main, "packages", "cli"), engineSourceFile: join(main, "packages", "engine", "src", "index.ts") }).problems).toHaveLength(1);
  });

  it("refuses an executing engine (build stamp) from another checkout even when the package links are local", () => {
    const { main, worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, worktree);
    const { problems } = checkFusionResolution({ cliPackageDir: join(worktree, "packages", "cli"), engineSourceFile: join(main, "packages", "engine", "src", "index.ts") });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("the engine executing this command comes from");
  });

  it("accepts a worktree whose packages resolve inside itself", () => {
    const { worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, worktree);
    expect(checkFusionResolution({ cliPackageDir: join(worktree, "packages", "cli"), engineSourceFile: join(worktree, "packages", "engine", "src", "index.ts") }).problems).toEqual([]);
  });

  it("does not police an installed CLI that is not inside a git checkout", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fusion-installed-")));
    expect(checkFusionResolution({ cliPackageDir: dir, engineSourceFile: "/somewhere/else/bin.js" }).problems).toEqual([]);
  });
});

describe("provenance manifest", () => {
  it("records versions, checkout identity, lockfile, task and config fingerprints without secrets", async () => {
    const { worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, worktree);
    process.env.FUSION_PROVENANCE_TEST_SECRET = "sk-test-do-not-record";
    try {
      const engineFile = join(worktree, "packages", "engine", "src", "index.ts");
      const stamp: EngineBuildStamp = { engineSourceFile: engineFile, engineVersion: "9.9.9", engineCommit: sh(worktree, "rev-parse", "HEAD"), engineDirty: false, builtAt: "2026-12-21T00:00:00.000Z" };
      const manifest = await collectProvenance({
        runId: "run-1", parentRunId: "run-0", attempt: 1, task: "Do X.", repo: "https://user:ghp_secret_token@github.com/o/r.git",
        invoker: { name: "@runfusion/fusion", version: "9.9.9", entry: "/x/bin.js", packageDir: join(worktree, "packages", "cli") },
        models: { coder: "openai/m" }, reasoning: { mode: "fixed", ladder: ["low"], rung: 0 }, verifyCommand: "pytest", config: { maxReviewRounds: 3 }, stamp,
      });
      expect(manifest.fusion.checkout).toMatchObject({ root: worktree, worktree: true, branch: "feature", dirty: false });
      expect(manifest.fusion.engine).toMatchObject({ version: "9.9.9", sourceFile: engineFile, bundled: true, buildCommit: stamp.engineCommit });
      expect(manifest.fusion.engine.packageLinks["@fusion/engine"]).toBe(join(worktree, "packages", "engine"));
      expect(manifest.fusion.buildDiffersFromCheckout).toBe(false);
      expect(manifest.fusion.resolutionProblems).toEqual([]);
      expect(manifest.fusion.lockfileSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(manifest.runtime).toMatchObject({ node: process.version, execPath: process.execPath, packageManagerDeclared: "pnpm@10.33.0" });
      expect(manifest.model.reasoning).toEqual({ mode: "fixed", ladder: ["low"], rung: 0 });
      expect(manifest.task).toEqual({ sha256: createHash("sha256").update("Do X.").digest("hex"), bytes: 5 });
      expect(manifest.parentRunId).toBe("run-0");
      expect(manifest.target.repo).toBe("https://github.com/o/r.git");
      const text = JSON.stringify(manifest);
      expect(text).not.toContain("ghp_secret_token");
      expect(text).not.toContain("sk-test-do-not-record");
      // The fingerprint follows the configuration, not key order.
      const again = await collectProvenance({ runId: "run-1", attempt: 1, task: "Do X.", repo: "r", models: {}, config: { maxReviewRounds: 3 }, stamp });
      const changed = await collectProvenance({ runId: "run-1", attempt: 1, task: "Do X.", repo: "r", models: {}, config: { maxReviewRounds: 4 }, stamp });
      expect(again.fingerprints.config).toBe(manifest.fingerprints.config);
      expect(changed.fingerprints.config).not.toBe(manifest.fingerprints.config);
    } finally {
      delete process.env.FUSION_PROVENANCE_TEST_SECRET;
    }
  });

  it("refuses a bundle whose bundled sources differ from HEAD, ignores commits elsewhere, and records a dirty tree", async () => {
    const { worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, worktree);
    const cliPackageDir = join(worktree, "packages", "cli");
    const engineFile = join(worktree, "packages", "engine", "src", "index.ts");
    const commit = (message: string) => sh(worktree, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-am", message);
    const stamp: EngineBuildStamp = { engineSourceFile: engineFile, engineCommit: sh(worktree, "rev-parse", "HEAD"), engineDirty: false, sourceTrees: { packages: sh(worktree, "rev-parse", "HEAD:packages") }, builtAt: "2026-12-21T00:00:00.000Z" };
    // A commit outside the bundled sources is not a stale build.
    writeFileSync(join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n# docs-only change\n");
    commit("docs");
    expect(await fusionPreflight({ cliPackageDir, stamp })).toEqual([]);
    // Uncommitted engine edits are recorded, not refused.
    writeFileSync(engineFile, "export const dirty = 1;\n");
    const dirty = await collectProvenance({ runId: "run-2", attempt: 1, task: "t", repo: "r", models: {}, config: {}, invoker: { name: "@runfusion/fusion", packageDir: cliPackageDir }, stamp });
    expect(dirty.fusion.checkout).toMatchObject({ dirty: true, dirtyEntries: 1 });
    expect(dirty.fusion.resolutionProblems).toEqual([]);
    // Committing an engine change after the build makes the bundle stale.
    commit("engine change");
    const stale = await collectProvenance({ runId: "run-2", attempt: 1, task: "t", repo: "r", models: {}, config: {}, invoker: { name: "@runfusion/fusion", packageDir: cliPackageDir }, stamp });
    expect(stale.fusion.buildDiffersFromCheckout).toBe(true);
    expect(stale.fusion.resolutionProblems.join("\n")).toContain("rebuild the CLI");
    // A stamp without source trees falls back to the build commit.
    expect((await fusionPreflight({ cliPackageDir, stamp: { ...stamp, sourceTrees: undefined } })).join("\n")).toContain("rebuild the CLI");
  });

  it("does not police an installed CLI inside the user's own git project, even with a foreign, stale stamp", async () => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), "fusion-user-project-")));
    const installed = join(project, "node_modules", "@runfusion", "fusion");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "@runfusion/fusion", version: "1.0.0" }));
    writeFileSync(join(project, "README.md"), "# app\n");
    sh(project, "init", "-q", "-b", "main");
    sh(project, "add", "README.md");
    sh(project, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    const stamp: EngineBuildStamp = { engineSourceFile: "/home/runner/work/fusion/packages/engine/src/autonomous-run/provenance.ts", engineCommit: "0".repeat(40), sourceTrees: { packages: "1".repeat(40) }, builtAt: "2026-12-21T00:00:00.000Z" };
    expect(await fusionPreflight({ cliPackageDir: installed, stamp })).toEqual([]);
  });

  it("strips userinfo from repository URLs and leaves other specs alone", () => {
    expect(sanitizeRepo("https://x-access-token:abc@github.com/o/r")).toBe("https://github.com/o/r");
    expect(sanitizeRepo("ssh://git@github.com/o/r.git")).toBe("ssh://github.com/o/r.git");
    expect(sanitizeRepo("o/r")).toBe("o/r");
    expect(sanitizeRepo("/local/path")).toBe("/local/path");
    expect(sanitizeRepo("https://host/o/r.git?token=abc#x")).toBe("https://host/o/r.git");
  });

  it("renders commit trailers that git parses as trailers", async () => {
    // FNXC:AutonomousRunProvenance 2026-12-22-01:43: source exports have no .git.
    // Exercise a real, known revision even when the runner itself has no checkout.
    const { worktree } = fusionCheckoutWithWorktree();
    const expected = sh(worktree, "rev-parse", "--verify", "HEAD^{commit}");
    const manifest = await collectProvenance({
      runId: "run-3", parentRunId: "run-2", attempt: 1, task: "Do Y.", repo: "r", models: {}, config: {}, stamp: null,
      invoker: { name: "@runfusion/fusion", packageDir: join(worktree, "packages", "cli") },
    });
    const message = `Title\n\nAssignment:\nDo Y.\n\n${commitTrailers(manifest)}\n`;
    const parsed = execFileSync("git", ["interpret-trailers", "--parse"], { input: message, encoding: "utf8" });
    expect(parsed).toContain("Fusion-Run-ID: run-3\n");
    expect(parsed).toContain("Fusion-Parent-Run-ID: run-2\n");
    expect(parsed).toContain(`Fusion-Task-SHA256: ${manifest.task.sha256}\n`);
    expect(parsed).toMatch(/Fusion-Engine-Commit: [0-9a-f]{40}(-dirty)?\n/);
    expect(parsed).toContain(`Fusion-Engine-Commit: ${expected}\n`);
    expect(parsed).toContain("Fusion-Authored-By: fn-run\n");
  });

  it("keeps trailers readable from a commit whose task has a --- rule and ends with Key: value lines", async () => {
    const manifest = await collectProvenance({ runId: "run-4", attempt: 1, task: "Do Z.\n---\nNotes: more\nOwner: someone", repo: "r", models: {}, config: {}, stamp: null });
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "fusion-trailer-repo-")));
    sh(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "f"), "x\n");
    sh(repo, "add", "f");
    sh(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", `Title\n\nAssignment:\nDo Z.\n---\nNotes: more\nOwner: someone\n\n${commitTrailers(manifest)}\n`);
    const trailers = sh(repo, "log", "-1", "--format=%(trailers:only,unfold)");
    expect(trailers).toContain("Fusion-Run-ID: run-4");
    expect(trailers).toContain("Fusion-Authored-By: fn-run");
    expect(trailers).not.toContain("Owner: someone");
  });
});

describe("a run started through a CLI that resolves the wrong checkout", () => {
  it("fails explicitly before any model call, records each attempt in provenance.json, and stays resumable once fixed", async () => {
    const { main, worktree } = fusionCheckoutWithWorktree();
    linkEngine(worktree, main);
    const target = mkdtempSync(join(tmpdir(), "fusion-provenance-target-"));
    sh(target, "init", "-q", "-b", "main");
    writeFileSync(join(target, "README.md"), "# t\n");
    sh(target, "add", "-A");
    sh(target, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    let agentsCreated = 0;
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-provenance-runs-"));
    const start = (runId?: string) => runAutonomousTask({
      repo: target, task: "Add a CHANGELOG.md file.", runsRoot, ...(runId ? { runId } : {}),
      isolatePython: false, repoMap: false, browserReview: false, differential: false,
      invoker: { name: "@runfusion/fusion", packageDir: join(worktree, "packages", "cli") },
      // Never a real model: a regression that lets the run proceed must fail here, not reach a provider.
      agentFactory: async () => {
        agentsCreated++;
        throw new Error("no agent may be created for a refused run");
      },
    });
    const { state } = await start();
    expect(agentsCreated).toBe(0);
    expect(state.outcome).toBe("failed");
    expect(state.failureReason).toContain("unintended checkout");
    expect(state.workspace).toBeUndefined();
    // The fault is the installation, not the run: resumable after relinking.
    expect(state.failureRecoverable).toBe(true);
    expect(resumeDisposition(state).resumable).toBe(true);
    const manifestPath = join(state.runDir, "provenance.json");
    const first = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(first.attempts).toHaveLength(1);
    expect(first.attempts[0].fusion.resolutionProblems.join("\n")).toContain(`@fusion/engine resolves to ${join(main, "packages", "engine")}`);
    // A resume adds an attempt instead of replacing the earlier record.
    await start(state.runId);
    expect(JSON.parse(readFileSync(manifestPath, "utf8")).attempts.map((a: { attempt: number }) => a.attempt)).toEqual([1, 2]);
    // A start that records no ResumeRecord (interrupted while preparing, no outcome; like a decision resume) still adds an attempt.
    const statePath = join(state.runDir, "state.json");
    const saved = JSON.parse(readFileSync(statePath, "utf8"));
    delete saved.outcome;
    delete saved.failureReason;
    delete saved.failureRecoverable;
    writeFileSync(statePath, JSON.stringify(saved));
    await start(state.runId);
    expect(JSON.parse(readFileSync(statePath, "utf8")).resumes ?? []).toHaveLength(saved.resumes?.length ?? 0);
    expect(JSON.parse(readFileSync(manifestPath, "utf8")).attempts.map((a: { attempt: number }) => a.attempt)).toEqual([1, 2, 3]);
    // An unreadable manifest is kept aside, not silently overwritten.
    writeFileSync(manifestPath, "{ not json");
    await start(state.runId);
    expect(readdirSync(state.runDir).some((f) => f.startsWith("provenance.json.corrupt-"))).toBe(true);
    expect(agentsCreated).toBe(0);
  });
});
