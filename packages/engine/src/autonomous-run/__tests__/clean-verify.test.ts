/**
 * FNXC:AutonomousRunDelivery 2026-12-21-19:12:
 * Codex acceptance F2, with real pipeline runs and scripted sessions: files ignored by the repository's .gitignore are neither fingerprinted nor delivered, so a workspace verification that passed only because of one must not gate delivery.
 * The gating verification re-runs on a clean checkout of the delivery commit, and the ignored inputs present in the workspace are reported as excluded.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { renderReport } from "../report.js";
import { VALUE_TASK, valueFixture, type ValueFixture } from "./value-cli-fixture.js";

/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
Scripted verdicts assess every plan criterion: the operator check the controller fixes at the front, the planner's one obligation, then the standard criteria (pipeline.ts since 0f42b1b0).
The former 1 + standard count left the last criterion unassessed, so every scripted approval was malformed and escalated (baseline failures in hosted runs 51417769358 and 51444374564).
*/
const CRITERIA = 2 + STANDARD_CRITERIA.length;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

/** The shared value CLI with expected.txt ignored, so a verification can depend on a file that is never delivered. */
const fixture = () => valueFixture({ criteria: ["value.txt contains 42"], extraFiles: { ".gitignore": "expected.txt\n" } });

interface Script {
  verify: string;
  install?: string;
  /** Extra files the coder writes next to value.txt=42 (ignored or generated ones are never delivered). */
  files?: Record<string, string>;
  push?: boolean;
  runsRoot?: string;
  runId?: string;
}

/*
FNXC:AutonomousRunVerification 2026-12-23-23:04:
Since 6260b136 (classifyVerification in probes.ts) a planner-selected verifier that is not a recognizable test runner (here a grep of value.txt) never counts as a pass; only an operator-authorized custom verifier does (classifyVerification, pinned in probes.test.ts).
These fixtures always meant their check as the operator's acceptance command, so they pass it as the operator's verifyCommand; without it verification could never pass, repairs looped into "stalled", and delivery never created the run branch (51439534319, 51444374564).
*/
async function run(script: Script, fx: ValueFixture = fixture()) {
  const remote = fx.remote;
  const events: string[] = [];
  const result = await runAutonomousTask({
    repo: remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: script.runsRoot ?? mkdtempSync(join(tmpdir(), "fusion-clean-runs-")), runId: script.runId,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, push: script.push ?? true,
    verifyCommand: script.verify,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async () => {
        if (options.role === "planner") return { text: json({ title: "Set value to 42", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains 42"], verifyCommand: script.verify, installCommand: script.install ?? null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          for (const [name, content] of Object.entries(script.files ?? {})) {
            mkdirSync(dirname(join(options.cwd, name)), { recursive: true });
            writeFileSync(join(options.cwd, name), content);
          }
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        return { text: json({ verdict: "approve", summary: "ok", criteria: Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "e" })), issues: [], findings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  const state = result.state as RunState;
  const branches = git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
  return { state, events, remote, branches, delivered: branches.includes(state.workspace!.branch) };
}

// Passes only when the ignored expected.txt holds the same value as value.txt.
const VERIFY_NEEDS_IGNORED = "test -f expected.txt && test \"$(cat value.txt)\" = \"$(cat expected.txt)\"";

describe("final verification on a clean checkout of the delivery commit", () => {
  it("refuses to commit or deliver a change whose verification passed only because of an ignored file", async () => {
    const r = await run({ verify: VERIFY_NEEDS_IGNORED, files: { "expected.txt": "42\n" } });
    // The workspace verification passed and the reviewer approved ...
    expect(r.state.verifications.every((v) => v.passed)).toBe(true);
    expect(r.state.approval).toBeDefined();
    // ... but the delivered tree does not contain expected.txt, so it fails on its own.
    expect(r.state.outcome).toBe("failed");
    expect(resumeDisposition(r.state).resumable).toBe(false);
    expect(r.delivered).toBe(false);
    expect(r.state.pushed).toBeFalsy();
    expect(r.state.commit).toBeUndefined();
    expect(r.state.failureReason).toContain("clean checkout");
    expect(r.state.failureReason).toContain("expected.txt");
    expect(r.state.cleanVerification).toMatchObject({ record: { passed: false, command: VERIFY_NEEDS_IGNORED }, excluded: { other: ["expected.txt"] } });
    expect(r.events.some((e) => e.startsWith("clean-verify-failed:"))).toBe(true);
    const report = renderReport(r.state);
    expect(report).toContain("clean checkout of commit");
    expect(report).toContain("excluded inputs");
    expect(report).toContain("`expected.txt`");
  });

  it("delivers when the change passes on its own, and reports ignored workspace files as excluded inputs", async () => {
    const r = await run({ verify: "grep -qx 42 value.txt", files: { "expected.txt": "scratch\n" } });
    expect(r.state.outcome).toBe("success");
    expect(r.delivered).toBe(true);
    // Approval rested on the operator's behavioral observations of the approved tree, not on the verify command alone.
    expect(r.state.behaviorEvidence).toMatchObject({ tree: r.state.approval!.tree, policyDigest: r.state.scopeDigest });
    expect(r.state.behaviorEvidence!.observations.map((o) => o.procedure)).toEqual([...Array(2).fill("app.py"), ...Array(8).fill("property:app.py")]);
    expect(r.state.cleanVerification).toMatchObject({ commit: r.state.commit, record: { passed: true }, excluded: { other: ["expected.txt"] } });
    expect(git(r.remote, "ls-tree", "-r", "--name-only", r.state.commit!).split("\n").sort()).toEqual([".gitignore", "app.py", "value.txt"]);
    expect(renderReport(r.state)).toMatch(/excluded inputs: .*`expected\.txt`/);
  });

  it("does not let generated dependencies the coder left in the workspace stand in for an install", async () => {
    const verify = "grep -qx 42 node_modules/dep/value.txt && grep -qx 42 value.txt";
    const r = await run({ verify, files: { "node_modules/dep/value.txt": "42\n" } });
    expect(r.state.verifications.at(-1)?.passed).toBe(true);
    expect(r.state.outcome).toBe("failed");
    expect(r.delivered).toBe(false);
    expect(r.state.failureReason).toContain("node_modules/");
    expect(r.state.cleanVerification?.excluded.generated).toEqual(["node_modules/"]);
  });

  it("re-runs the install command in the clean checkout, so generated dependencies are rebuilt from the delivered tree", async () => {
    const install = "mkdir -p node_modules/dep && echo 42 > node_modules/dep/value.txt";
    const r = await run({ verify: "grep -qx 42 node_modules/dep/value.txt && grep -qx 42 value.txt", install });
    expect(r.state.outcome).toBe("success");
    expect(r.delivered).toBe(true);
    expect(r.state.cleanVerification).toMatchObject({ install: { command: install, exitCode: 0 }, record: { passed: true } });
    expect(readFileSync(join(r.state.cleanVerification!.dir, "node_modules", "dep", "value.txt"), "utf8")).toBe("42\n");
    expect(git(r.remote, "ls-tree", "-r", "--name-only", r.state.commit!)).not.toContain("node_modules");
  });

  it("runs the clean verification on a commit adopted after an interruption", async () => {
    const fx = fixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-clean-runs-"));
    const first = await run({ verify: "grep -qx 42 value.txt", push: false, runsRoot }, fx);
    expect(first.state.outcome).toBe("success");
    // The process died after the delivery commit but before its clean verification was saved (the recorded one is for another commit); meanwhile the workspace gained an ignored file the verification now needs.
    writeFileSync(join(first.state.workspace!.dir, "expected.txt"), "42\n");
    const statePath = join(first.state.runDir, "state.json");
    const stored = JSON.parse(readFileSync(statePath, "utf8"));
    Object.assign(stored, { phase: "committing", outcome: "failed", failureRecoverable: true, failureReason: "interrupted", commit: undefined, cleanVerification: { ...stored.cleanVerification, commit: "0".repeat(40) }, verifyCommand: VERIFY_NEEDS_IGNORED, completedPhases: stored.completedPhases.filter((p: string) => !["committing", "delivering", "done"].includes(p)) });
    writeFileSync(statePath, JSON.stringify(stored));
    const second = await run({ verify: VERIFY_NEEDS_IGNORED, runsRoot, runId: first.state.runId }, fx);
    expect(second.events.some((e) => e.startsWith("commit-recovered:"))).toBe(true);
    expect(second.state.outcome).toBe("failed");
    expect(second.state.failureReason).toContain("fails it on a clean checkout");
    expect(second.state.failureReason).toContain("expected.txt");
    expect(second.state.commit).toBeUndefined();
    expect(second.delivered).toBe(false);
  });

  it("refuses to deliver a committed change without a passing clean verification of that commit", async () => {
    const fx = fixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-clean-runs-"));
    const first = await run({ verify: "grep -qx 42 value.txt", push: false, runsRoot }, fx);
    expect(first.state.outcome).toBe("success");
    const statePath = join(first.state.runDir, "state.json");
    const stored = JSON.parse(readFileSync(statePath, "utf8"));
    // A state whose clean verification is missing (or names another commit) reaches delivery on resume.
    Object.assign(stored, { phase: "delivering", outcome: undefined, cleanVerification: { ...stored.cleanVerification, commit: "0".repeat(40) }, completedPhases: stored.completedPhases.filter((p: string) => !["delivering", "done"].includes(p)) });
    writeFileSync(statePath, JSON.stringify(stored));
    const second = await run({ verify: "grep -qx 42 value.txt", runsRoot, runId: first.state.runId }, fx);
    expect(second.state.outcome).toBe("failed");
    expect(second.state.failureReason).toContain("no passing verification on a clean checkout");
    expect(second.delivered).toBe(false);
  });
});
