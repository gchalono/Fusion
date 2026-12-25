/**
 * FNXC:AutonomousRunReviewRouting 2026-12-25-01:38:
 * Deterministic regression for authorized live run 51699466332 (successor-7 360bd18c): round 1 reported a controller-confirmed reproducible defect (R1r-F1) beside a judgment finding on the standard Tests criterion with escalate:true (R1r-F2).
 * findingsDisposition escalated on the judgment before routing the confirmed defect, so the run ended review_escalated with zero repair iterations and the fixable defect never reached the coder.
 * Operator requirement (2026-12-25): confirmed defects reach the coder, technically resolvable judgments are resolved autonomously within a bound, and a genuine operator judgment still escalates without delivery.
 * Scripted planner, coder and reviewer sessions only: no model, no network, no paid inference.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";
import { upholdSpecCheck } from "./fixtures/spec-check.js";

/** Plan matrix for the one-criterion plan: 1 operator check, 2 the planner's obligation, then the standard criteria (3 = Tests, 4 = Maintainability). */
const CRITERIA = 2 + STANDARD_CRITERIA.length;
const TESTS_CRITERION = 3;

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const PLAN = json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: null, installCommand: null, differential: null });
const allMet = (unmet: number[] = []) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const DEFECT_SUMMARY = "value.txt does not contain 42";
/** The live R1r-F1 shape: a reproducible defect whose command the controller confirms on a fresh candidate copy. */
const defect = () => ({
  id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: DEFECT_SUMMARY,
  expected: "42", actual: "40", reproduction: "grep -qx 42 value.txt", acceptance: "value.txt contains exactly 42", escalate: false,
});
/** The live R1r-F2 shape: a judgment on the standard Tests criterion, no executable reproduction, escalated by the reviewer. The coder can settle it by adding tests. */
const coverageJudgment = () => ({
  id: "F2", severity: "major", kind: "judgment", criteria: [TESTS_CRITERION], file: "app.py", line: 1,
  summary: "The tests do not demonstrably cover every required negative/boundary case from the specification.",
  evidence: "No test exercises the missing-file and unknown-input error paths.", acceptance: "Tests assert every specified negative and boundary case.", escalate: true,
});
/** A genuine operator decision: no code or test change can settle it. */
const policyJudgment = () => ({
  id: "POLICY", severity: "major", kind: "judgment", criteria: [1], file: "value.txt", line: 1,
  summary: "POLICY-CONCERN: whether 42 may be published is a product decision.", evidence: "Conflicts with the deployment policy.", escalate: true,
});
const review = (findings: unknown[], unmet: number[]) => json({ verdict: "revise", summary: "Not yet acceptable.", criteria: allMet(unmet), issues: [], findings });
const approve = () => json({ verdict: "approve", summary: "Correct.", criteria: allMet(), issues: [], findings: [] });

/** Coder writes `values[i]` on its i-th turn; the reviewer answers `reviews[j]` on its j-th prompt (re-checks included) and `fallback` once the script is exhausted. */
async function run(script: { values: string[]; reviews: string[]; fallback: string }) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const events: string[] = [];
  const criteria = JSON.parse(PLAN.replace(/^```json\n|\n```$/g, "")).acceptanceCriteria as string[];
  const fx = valueFixture({ criteria });
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-mixed-escalation-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        const specCheck = upholdSpecCheck(text);
        if (specCheck) return { text: specCheck, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "planner") return { text: PLAN, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          writeFileSync(join(options.cwd, "value.txt"), `${script.values[Math.min(turn, script.values.length - 1)]}\n`);
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        return { text: script.reviews[turn] ?? script.fallback, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  /** Branches on the bare remote other than main: anything here was delivered. */
  const delivered = execFileSync("git", ["-C", fx.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads"], { encoding: "utf8" })
    .split("\n").filter((b) => b && b !== "main");
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, events, delivered };
}

describe("live run 51699466332: a confirmed defect beside an escalated, technically resolvable judgment", () => {
  it("S1 routes the confirmed defect to the coder instead of escalating in round 1, and succeeds once the defect is fixed and the reviewer approves", async () => {
    const { state, coderPrompts } = await run({ values: ["40", "42"], reviews: [review([defect(), coverageJudgment()], [1, TESTS_CRITERION])], fallback: approve() });
    // Successor-7: review_escalated after one coder turn; the confirmed defect never reached the coder.
    expect(coderPrompts.length).toBeGreaterThanOrEqual(2);
    expect(coderPrompts[1]).toContain(DEFECT_SUMMARY);
    expect(state.outcome).toBe("success");
  });

  it("S2 bounds a resolvable judgment the reviewer keeps raising: the coder gets it, then the run escalates without delivering anything", async () => {
    const stubborn = review([coverageJudgment()], [TESTS_CRITERION]);
    const { state, coderPrompts, delivered } = await run({ values: ["42"], reviews: [], fallback: stubborn });
    expect(coderPrompts.length).toBeGreaterThanOrEqual(2);
    expect(coderPrompts.length).toBeLessThanOrEqual(4);
    expect(state.outcome).toBe("review_escalated");
    expect(delivered).toEqual([]);
  });
});

describe("controls that hold before and after the correction", () => {
  it("S3 never delivers while a genuine operator judgment stands, even beside a confirmed defect that gets fixed", async () => {
    const { state, delivered } = await run({ values: ["40", "42"], reviews: [review([defect(), policyJudgment()], [1])], fallback: review([policyJudgment()], [1]) });
    expect(state.outcome).toBe("review_escalated");
    expect(delivered).toEqual([]);
  });

  it("S4 a confirmed defect alone is revised and then approved", async () => {
    const { state, coderPrompts } = await run({ values: ["40", "42"], reviews: [review([defect()], [1])], fallback: approve() });
    expect(coderPrompts.length).toBe(2);
    expect(coderPrompts[1]).toContain(DEFECT_SUMMARY);
    expect(state.outcome).toBe("success");
  });
});
