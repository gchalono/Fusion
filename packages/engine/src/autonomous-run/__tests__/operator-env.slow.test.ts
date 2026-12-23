/**
 * FNXC:AutonomousRunVerification 2026-12-22-03:36:
 * Delegated D-E: the operator behavioral check observes a project that imports an installed dependency through a controller-owned, per-revision dependency environment.
 * Real sandboxed observations: the candidate and base import their own revision's installed packages, the trusted reference never sees a candidate-installed package, the environment is read-only while observed, an install failure abstains without settling the challenge as a candidate failure, a run without an install command produces the exact pre-change evidence, and a delivery replay of the same tree reaches identical evidence.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BehaviorFailure, judgeBehavior, observeBehavior, type BehaviorChallenge, type BehaviorProperty } from "../behavior-evidence.js";
import { OperatorEnvError, operatorEnvironments, type OperatorEnvironments } from "../operator-env.js";
import { detectSandbox } from "../sandbox.js";
import type { SourceScope } from "../source-scope.js";
import type { Workspace } from "../workspace.js";

const sandbox = await detectSandbox();
const describeSandboxed = sandbox.kind === "none" ? describe.skip : describe;

const criterion = "scale any integer";
const SECRET = "7".repeat(64);
const challenge = (secret = SECRET): BehaviorChallenge => ({ secret, replay: { [criterion]: [] } });
const canonical = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

// The trusted reference doubles its input. Should it ever see the candidate-only `leak` package it prints a different value, so the operator's own cases disagree with it.
const REFERENCE = "import sys\ntry:\n    import leak\n    print('leaked')\nexcept ImportError:\n    print(2 * int(sys.argv[1]))\n";
const DOUBLE: BehaviorProperty = { reference: REFERENCE, args: [{ int: [-1000, 1000] }], count: 8 };
const scope = (baseCommit: string): SourceScope => ({
  task: "t", baseCommit, baseFiles: ["app.py", "install.py"], changes: { "app.py": "M", "install.py": "M" },
  checks: [{ criterion, entry: "app.py", cases: [{ argv: ["4"], before: "4\n", expected: "8\n" }, { argv: ["-1"], before: "-1\n", expected: "-2\n" }], property: DOUBLE }],
});

// install.py runs inside the revision's environment (python3 on PATH is the venv's), so it writes into that venv's site-packages.
const installer = (modules: Record<string, string>) => `import os, sysconfig\nsite = sysconfig.get_paths()["purelib"]\n${Object.entries(modules).map(([name, body]) => `open(os.path.join(site, ${JSON.stringify(name + ".py")}), "w").write(${JSON.stringify(body)})`).join("\n")}\n`;
const INSTALL = "python3 install.py";
const BASE_APP = "import sys\nimport scaledep\nprint(int(sys.argv[1]) * scaledep.K)\n";

/** A repository whose base imports `scaledep` (K = 1), installed only by install.py. Commit dates are fixed so the base commit id is reproducible. */
function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fusion-operator-env-")));
  const env = { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env }).trim();
  git("init", "-q");
  const write = (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    git("add", ".");
    return git("write-tree");
  };
  write({ "app.py": BASE_APP, "install.py": installer({ scaledep: "K = 1\n" }) });
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  const runDir = realpathSync(mkdtempSync(join(tmpdir(), "fusion-operator-env-run-")));
  return { ws: { dir, baseCommit: git("rev-parse", "HEAD") } as Workspace, write, runDir };
}

function environments(runDir: string, installCommand = INSTALL, builds: string[] = []): OperatorEnvironments {
  return operatorEnvironments({ root: join(runDir, "operator-env"), installCommand, env: {}, hide: [runDir], timeoutMs: () => 60_000, onBuild: (revision) => { builds.push(revision); } });
}

const observe = (f: ReturnType<typeof fixture>, tree: string, envs?: OperatorEnvironments) =>
  observeBehavior(f.ws, tree, scope(f.ws.baseCommit), "p".repeat(64), [criterion], () => 15_000, challenge(), envs);

describeSandboxed("operator behavioral check with a dependency environment", () => {
  // One repository and run directory for the whole file, so the base revision's environment is built once (each build creates a venv with pip, about 3 s) and later tests exercise verified reuse.
  const f = fixture();
  const builds: string[] = [];
  const shared = () => environments(f.runDir, INSTALL, builds);
  // The candidate's own install provides K = 2 and a `leak` package: it prints 2x only with its own environment, while its base (K = 1) prints x for the controls, and the reference must not see `leak`.
  const tree = f.write({ "app.py": BASE_APP, "install.py": installer({ scaledep: "K = 2\n", leak: "" }) });
  let first: Awaited<ReturnType<typeof observeBehavior>>;

  it("observes each revision in its own environment: the candidate imports its installed dependency, the trusted reference never sees a candidate-only package, and nothing is observable without an environment", async () => {
    first = await observe(f, tree, shared());
    expect(first.observations).toHaveLength(10);
    const installDigest = createHash("sha256").update(INSTALL).digest("hex");
    expect(first.environments).toEqual({
      base: { installDigest, manifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
      candidate: { installDigest, manifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(first.environments!.base.manifestDigest).not.toBe(first.environments!.candidate.manifestDigest);
    expect(builds).toEqual([f.ws.baseCommit, tree]);
    // Non-secret identifiers only: neither the environment's location nor the challenge secret is recorded.
    expect(JSON.stringify(first)).not.toContain(f.runDir);
    expect(JSON.stringify(first)).not.toContain(SECRET);
    await expect(observe(f, tree)).rejects.toThrow("inconclusive behavioral observation");
  });

  it("delivery replay of the same tree reuses the verified environments and reaches identical evidence; a modified environment is rebuilt", async () => {
    // A fresh builder over the same root, as for delivery or after a resume: the recorded manifest is re-verified, not trusted.
    const before = builds.length;
    const second = await observe(f, tree, shared());
    expect(canonical(second)).toBe(canonical(first));
    expect(builds.length).toBe(before);
    await appendFile(join(f.runDir, "operator-env", tree, "venv", "pyvenv.cfg"), "# modified\n");
    await observe(f, tree, shared());
    expect(builds.slice(before)).toEqual([tree]);
  });

  it("a wrong candidate that imports its dependency is still a candidate failure", async () => {
    const wrong = f.write({ "app.py": "import sys\nimport scaledep\nprint(3 * int(sys.argv[1]) * scaledep.K)\n", "install.py": installer({ scaledep: "K = 1\n" }) });
    await expect(observe(f, wrong, shared())).rejects.toBeInstanceOf(BehaviorFailure);
  });

  it("the environment is read-only while observed: a candidate that writes into it is inconclusive and leaves it unchanged", async () => {
    const writer = f.write({ "app.py": "import os, sys\nimport scaledep\nopen(os.path.join(os.path.dirname(scaledep.__file__), 'scaledep.py'), 'w').write('K = 1000\\n')\nprint(2 * int(sys.argv[1]) * scaledep.K)\n", "install.py": installer({ scaledep: "K = 1\n" }) });
    const before = builds.length;
    await expect(observe(f, writer, shared())).rejects.toThrow("inconclusive behavioral observation");
    const site = execFileSync("find", [join(f.runDir, "operator-env", writer, "venv"), "-name", "scaledep.py"], { encoding: "utf8" }).trim();
    expect(readFileSync(site, "utf8")).toBe("K = 1\n");
    // The recorded manifest still verifies, so the next observation reuses the environment instead of rebuilding it.
    expect(builds.slice(before)).toEqual([writer]);
    await expect(observe(f, writer, shared())).rejects.toThrow("inconclusive behavioral observation");
    expect(builds.slice(before)).toEqual([writer]);
  });

  it("a failing or timed-out install abstains: it is never a candidate failure and leaves the challenge pending", async () => {
    // Through the challenge seam the pipeline uses (judgeBehavior): the error is not a candidate failure, and the tree's challenge is not settled as one.
    const failing = environments(join(f.runDir, "failing"), "python3 -c 'raise SystemExit(3)'");
    const runsRoot = realpathSync(mkdtempSync(join(tmpdir(), "fusion-operator-env-runs-")));
    const policy = "a".repeat(64);
    const error = await judgeBehavior(runsRoot, policy, tree, "run-1", (c) =>
      observeBehavior(f.ws, tree, scope(f.ws.baseCommit), policy, [criterion], () => 15_000, c, failing)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperatorEnvError);
    expect(error).not.toBeInstanceOf(BehaviorFailure);
    expect((error as Error).message).toMatch(/dependency environment install exited 3/);
    const store = JSON.parse(readFileSync(join(runsRoot, ".behavior-challenges", `${policy}.json`), "utf8"));
    expect(store.trees[tree].verdict).toBe("pending");
    expect(store.counterexamples).toEqual({});
    const slow = operatorEnvironments({ root: join(f.runDir, "slow-env"), installCommand: "sleep 30", env: {}, hide: [f.runDir], timeoutMs: () => 1_500 });
    await expect(observe(f, tree, slow)).rejects.toThrow(/dependency environment install timed out/);
  });

  it("a different install command never reuses an environment built by another", async () => {
    const other: string[] = [];
    await observe(f, tree, environments(f.runDir, INSTALL + " ", other));
    expect(other).toEqual([f.ws.baseCommit, tree]);
  });

  it("without an install command the evidence is byte-identical to the pre-change evidence", async () => {
    const plain = fixture();
    writeFileSync(join(plain.ws.dir, "app.py"), "import sys\nprint(int(sys.argv[1]))\n");
    // Rebuild the base without the dependency so it is observable with system Python, as before this change.
    const env = { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: plain.ws.dir, encoding: "utf8", env }).trim();
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "plain");
    const ws = { dir: plain.ws.dir, baseCommit: git("rev-parse", "HEAD") } as Workspace;
    const doubled = plain.write({ "app.py": "import sys\nprint(2 * int(sys.argv[1]))\n" });
    const evidence = await observeBehavior(ws, doubled, scope(ws.baseCommit), "p".repeat(64), [criterion], () => 15_000, challenge());
    expect(Object.keys(evidence)).toEqual(["tree", "baseCommit", "policyDigest", "challenge", "observations"]);
    expect(existsSync(join(plain.runDir, "operator-env"))).toBe(false);
    // Recorded from the unmodified engine (e126fdf2b) for this exact fixture.
    expect(createHash("sha256").update(canonical(evidence)).digest("hex")).toBe(PRE_CHANGE_EVIDENCE_DIGEST);
  });
});

const PRE_CHANGE_EVIDENCE_DIGEST = "e329ce72870e0e363aeeed5ce716fff2f74474ed151d456e4e8bccdec6e5013f";
