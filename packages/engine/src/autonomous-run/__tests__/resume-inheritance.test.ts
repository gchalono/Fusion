/**
 * FNXC:AutonomousRunRecovery 2026-12-21-13:35:
 * CLI walkthrough defects: a resumed --push run never pushed, a resume without model flags ran on different models than the spending policy checked, and resuming a finished run reported a spending error instead of why it cannot resume.
 * Real pipeline runs with scripted sessions: the first attempt fails recoverably in planning, the resume continues.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type CreateRoleAgentOptions, type ModelRef, type RoleAgent } from "../agents.js";
import { inheritResumeOptions, ResumeRefusedError, runAutonomousTask, type AutonomousRunOptions, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { SpendingPolicyError } from "../spending-policy.js";
import type { SourceScope } from "../source-scope.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
Scripted verdicts assess every plan criterion: the operator check the controller fixes at the front, the planner's one obligation, then the standard criteria (pipeline.ts since 0f42b1b0).
The former 1 + standard count left the last criterion unassessed, so every scripted approval was malformed and escalated (baseline failures in hosted runs 51417769358 and 51444374564).
*/
const CRITERIA = 2 + STANDARD_CRITERIA.length;
/*
FNXC:AutonomousRunRecovery 2026-12-23-23:04:
The first attempt must fail recoverably. A missing credential used to stand in for that, but b9f66f1e made credential failures need an explicit operator correction (provider-errors.test.ts "ends a missing credential as an auth failure"), so every resume here was refused. A transient upstream error is the recoverable provider failure this suite means.
*/
const TRANSIENT = "503 Service Unavailable: upstream overloaded";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const local = (role: string): ModelRef => ({ provider: "local", modelId: role });
const STORED = { planner: local("planner"), coder: local("coder"), reviewer: local("reviewer") };

/** Operator scope of each remote built here. */
const scopes = new Map<string, SourceScope>();

function bareRemote(): string {
  const fx = valueFixture({ criteria: ["value.txt contains 42"] });
  scopes.set(fx.remote, fx.scope);
  return fx.remote;
}

/*
FNXC:AutonomousRunVerification 2026-12-23-23:04:
Since 6260b136 (classifyVerification in probes.ts) a planner-selected verifier that is not a recognizable test runner (here a grep of value.txt) never counts as a pass; only an operator-authorized custom verifier does (classifyVerification, pinned in probes.test.ts).
These fixtures always meant their check as the operator's acceptance command, so they pass it as the operator's verifyCommand; without it verification could never pass, repairs looped into "stalled", and delivery never created the run branch (51439534319, 51444374564).
*/
/** One attempt with scripted sessions; `plannerFails` ends it with a recoverable provider error. Records the model each session was created with. */
async function attempt(base: Partial<AutonomousRunOptions> & { repo: string; runsRoot: string }, plannerFails: boolean, seen: Array<[string, ModelRef | undefined]>) {
  const result = await runAutonomousTask({
    task: VALUE_TASK, sourceScope: scopes.get(base.repo), isolatePython: false, repoMap: false, browserReview: false, differential: false,
    verifyCommand: "grep -qx 42 value.txt",
    ...base,
    agentFactory: async (options: CreateRoleAgentOptions) => {
      seen.push([options.role, options.model]);
      return {
        role: options.role,
        prompt: async () => {
          if (options.role === "planner") {
            if (plannerFails) return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: TRANSIENT };
            return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains 42"], verifyCommand: "grep -qx 42 value.txt", installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
          }
          if (options.role === "coder") {
            writeFileSync(join(options.cwd, "value.txt"), "42\n");
            return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          return { text: json({ verdict: "approve", summary: "ok", criteria: Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "e" })), issues: [], findings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
    },
  });
  return result.state as RunState;
}

describe("resume inherits the original request", () => {
  it("pushes on resume when the original run asked for --push", async () => {
    const remote = bareRemote();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-resume-runs-"));
    const first = await attempt({ repo: remote, runsRoot, push: true, models: STORED }, true, []);
    expect(first.outcome).toBe("failed");
    expect(first.failureRecoverable).toBe(true);
    expect(first.delivery).toEqual({ push: true, pr: false, draftPr: false });
    // The CLI's resume passes push: false when the flag is absent.
    const second = await attempt({ repo: remote, runsRoot, runId: first.runId, push: false, pr: false, draftPr: false, models: {} }, false, []);
    expect(second.outcome).toBe("success");
    expect(second.pushed).toBe(true);
    expect(git(remote, "rev-parse", `refs/heads/${second.workspace!.branch}`)).toBe(second.commit);
  });

  it("does not push on resume when neither the original run nor the resume asked for it", async () => {
    const remote = bareRemote();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-resume-runs-"));
    const first = await attempt({ repo: remote, runsRoot, models: STORED }, true, []);
    const second = await attempt({ repo: remote, runsRoot, runId: first.runId, push: false, models: {} }, false, []);
    expect(second.outcome).toBe("success");
    expect(second.pushed).toBeFalsy();
    expect(git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("main");
  });

  it.each([
    ["an API caller passing no models", undefined],
    ["the CLI passing an empty model map", {}],
  ])("runs every session on the stored models for %s", async (_name, models) => {
    const remote = bareRemote();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-resume-runs-"));
    const first = await attempt({ repo: remote, runsRoot, models: STORED }, true, []);
    const seen: Array<[string, ModelRef | undefined]> = [];
    const second = await attempt({ repo: remote, runsRoot, runId: first.runId, models }, false, seen);
    expect(second.outcome).toBe("success");
    expect(seen.length).toBeGreaterThanOrEqual(3);
    for (const [role, model] of seen) expect(model).toEqual(STORED[role as keyof typeof STORED]);
  });

  it("lets a resume override one role and keeps the stored model for the others", async () => {
    const remote = bareRemote();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-resume-runs-"));
    const first = await attempt({ repo: remote, runsRoot, models: STORED }, true, []);
    const seen: Array<[string, ModelRef | undefined]> = [];
    await attempt({ repo: remote, runsRoot, runId: first.runId, models: { coder: local("other") } }, false, seen);
    for (const [role, model] of seen) expect(model).toEqual(role === "coder" ? local("other") : STORED[role as keyof typeof STORED]);
    // The override is recorded, so the report, provenance and a later plain resume name the model that actually ran.
    const state = JSON.parse(readFileSync(join(first.runDir, "state.json"), "utf8")) as RunState;
    expect(state.models).toEqual({ planner: "local/planner", coder: "local/other", reviewer: "local/reviewer" });
    expect(readFileSync(join(first.runDir, "report.md"), "utf8")).toContain("local/other");
  });
});

describe("resume refusals and the spending policy (no sessions)", () => {
  function storedRun(fields: Partial<RunState>): { runsRoot: string; runId: string } {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-resume-stored-"));
    const runId = "stored-run";
    const runDir = join(runsRoot, runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "state.json"), JSON.stringify({ version: 1, runId, runDir, task: "t", repo: "/nonexistent", createdAt: "", updatedAt: "", phase: "coding", completedPhases: ["preparing", "planning"], verifications: [], reviews: [], filesChanged: [], usage: {}, models: { planner: "openai/x", coder: "openai/x", reviewer: "openai/x" }, ...fields }));
    return { runsRoot, runId };
  }

  it("reports why a finished run cannot resume before checking models or budget", async () => {
    const { runsRoot, runId } = storedRun({ phase: "done", outcome: "success" });
    const before = readFileSync(join(runsRoot, runId, "state.json"), "utf8");
    await expect(runAutonomousTask({ repo: "/nonexistent", task: "t", runsRoot, runId })).rejects.toThrow(ResumeRefusedError);
    expect(readFileSync(join(runsRoot, runId, "state.json"), "utf8")).toBe(before);
  });

  it("refuses a decision for a run that is not waiting for one before checking models or budget", async () => {
    const { runsRoot, runId } = storedRun({ phase: "done", outcome: "success" });
    await expect(runAutonomousTask({ repo: "/nonexistent", task: "t", runsRoot, runId, decision: { choice: "A" } })).rejects.toThrow(/not waiting for a decision/);
  });

  it("treats a role stored as \"default\" as the configured default provider, which needs a budget", async () => {
    const { runsRoot, runId } = storedRun({ outcome: "failed", failureRecoverable: true, failureReason: "interrupted", models: { planner: "default", coder: "mock/m", reviewer: "mock/m" } });
    await expect(runAutonomousTask({ repo: "/nonexistent", task: "t", runsRoot, runId, models: {} })).rejects.toThrow(/planner has no explicit model/);
  });

  it("checks the stored paid models when an API resume passes none, so it cannot run unbudgeted", async () => {
    const { runsRoot, runId } = storedRun({ outcome: "failed", failureRecoverable: true, failureReason: "interrupted" });
    await expect(runAutonomousTask({ repo: "/nonexistent", task: "t", runsRoot, runId })).rejects.toThrow(SpendingPolicyError);
    await expect(runAutonomousTask({ repo: "/nonexistent", task: "t", runsRoot, runId, models: {} })).rejects.toThrow(/openai\/x is not an offline/);
  });
});

describe("inheritResumeOptions", () => {
  it("keeps stored delivery sticky and lets a resume add delivery", () => {
    const base = { repo: "r", task: "t" };
    expect(inheritResumeOptions({ ...base, push: false }, { delivery: { push: true, pr: true, draftPr: true } }, undefined)).toMatchObject({ push: true, pr: true, draftPr: true });
    expect(inheritResumeOptions({ ...base, push: true }, { delivery: { push: false, pr: false, draftPr: false } }, undefined)).toMatchObject({ push: true, pr: false });
    // A recorded --draft without --pr made no PR, so it does not turn a later --pr into a draft.
    expect(inheritResumeOptions({ ...base, pr: true }, { delivery: { push: false, pr: false, draftPr: true } }, undefined)).toMatchObject({ pr: true, draftPr: false });
    // A state file written before delivery was recorded keeps whatever the resume passes.
    expect(inheritResumeOptions({ ...base, push: false }, {}, undefined).push).toBe(false);
  });
});
