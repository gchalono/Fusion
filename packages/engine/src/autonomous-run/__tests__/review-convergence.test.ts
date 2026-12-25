/**
 * FNXC:AutonomousRunReviewConvergence 2026-12-25-03:22:
 * Successor-8 live run 51713246416 (DealSpec#23 8054485216): round 1 ended review_escalated with 0 corrective iterations.
 * The reviewer returned an explicit "revise" verdict with two controller-confirmed findings and left two criteria unassessed; the first targeted completion turn closed both gaps
 * (the controller recorded every criterion supported), yet the controller demanded a separate complete final verdict, spent two more turns, escalated, and routed neither confirmed finding
 * because a two-clause requirement cited by a met and an unmet criterion made those criteria "contested".
 * Synthetic value-task fixtures reproduce each mechanism; nothing here is specific to the evaluation application.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { valueFixture } from "./value-cli-fixture.js";
import { upholdSpecCheck } from "./fixtures/spec-check.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const OPERATOR_CHECK = "value.txt contains 42";
const TASK = "Make value.txt contain 42.\n\n- value.txt holds the number 42.\n- value.txt ends with exactly one newline.";
/** Two planner criteria cite S-002, as criteria 3 and 4 of the live run both cited S-009. */
const OBLIGATIONS = ["[S-001, S-002] value.txt holds the number 42", "[S-002, S-003] value.txt holds 42 followed by exactly one newline"];
const CRITERIA = [OPERATOR_CHECK, ...OBLIGATIONS, ...STANDARD_CRITERIA];
const S002 = "value.txt holds the number 42.";
const LONG = "the trailing-newline check of criterion 3 reads the file bytes, criterion 2 only the parsed number";

type Maps = Record<number, Record<string, boolean>>;
const ALL_MET: Maps = { 2: { "S-001": true, "S-002": true }, 3: { "S-002": true, "S-003": true } };
/** The N1 shape: S-002 met under criterion 2, unmet under criterion 3. */
const CONTRADICTORY: Maps = { 2: { "S-001": true, "S-002": true }, 3: { "S-002": false, "S-003": true } };
const CONSISTENT_UNMET: Maps = { 2: { "S-001": true, "S-002": false }, 3: { "S-002": false, "S-003": true } };
const verdict = (kind: "approve" | "revise", maps: Maps, unmet: number[], extra: Record<string, unknown> = {}) => json({
  verdict: kind, summary: kind === "approve" ? "ok" : "wrong", issues: [],
  criteria: CRITERIA.map((_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked", ...(maps[i + 1] ? { requirements: maps[i + 1] } : {}) })),
  findings: [], ...extra,
});
/** An expectation no requirement states (the live R2-F1 shape): the reproduction fails on a correct candidate. */
const UNSUPPORTED = { id: "F1", severity: "major", kind: "reproducible", criteria: [3], file: "value.txt", line: 1, summary: "value.txt must be written in words",
  expected: "forty-two", actual: "42", reproduction: "grep -qx forty-two value.txt", acceptance: "value.txt contains forty-two" };
/** A genuine defect: text after 42 violates S-002 everywhere. */
const REAL = { id: "F1", severity: "major", kind: "reproducible", criteria: [2, 3], file: "value.txt", line: 1, summary: "value.txt has text after 42",
  expected: "42", actual: "42 extra", reproduction: "grep -qx 42 value.txt", acceptance: S002 };
const approve = verdict("approve", ALL_MET, []);
const contradictory = (...findings: unknown[]) => verdict("revise", CONTRADICTORY, [3], { findings });
/** The reconciliation answer that withdraws the unsupported finding: criterion 3 was judged unmet in the first answer, so the reversal guard needs a reason. */
/** Approval after the dismissal: criteria 2 and 3 were judged unmet on the same diff, so both need a reversal reason. */
const reconciledApproveAll = verdict("approve", ALL_MET, [], { reversals: [2, 3].map((criterion) => ({ criterion, evidence: "Adjudication D1 dismissed R1-F1: S-002 requires the number 42, which value.txt holds." })) });
const reconciledApprove = verdict("approve", ALL_MET, [], { reversals: [{ criterion: 3, evidence: "S-002 only requires the number 42; F1's expectation (words) is stated by no requirement, and value.txt holds 42." }] });

interface Script { task?: string; rulings?: string[]; reviews: string[]; values?: string[]; coder?: string[]; mode?: "static" | "probe"; reviewerError?: (text: string, turn: number) => string | undefined; runId?: string; runsRoot?: string; obligations?: string[] }

async function run(script: Script, fx = valueFixture({ criteria: [OPERATOR_CHECK], task: script.task ?? TASK })) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const plannerPrompts: string[] = [];
  const adjudications: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const runsRoot = script.runsRoot ?? mkdtempSync(join(tmpdir(), "fusion-spec-fidelity-"));
  const values = script.values ?? ["42"];
  const result = await runAutonomousTask({
    repo: fx.remote, task: script.task ?? TASK, sourceScope: fx.scope, runsRoot,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, reviewMode: script.mode ?? "static",
    ...(script.runId ? { runId: script.runId } : {}),
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        const specCheck = upholdSpecCheck(text);
        if (specCheck) return { text: specCheck, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "planner") {
          plannerPrompts.push(text);
          return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: script.obligations ?? OBLIGATIONS, verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          writeFileSync(join(options.cwd, "value.txt"), `${values[Math.min(turn, values.length - 1)]}\n`);
          return { text: script.coder?.[Math.min(turn, script.coder.length - 1)] ?? "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (text.startsWith("Dispute adjudication.")) {
          const turn = adjudications.push(text) - 1;
          return { text: script.rulings?.[turn] ?? json({ rulings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        const error = script.reviewerError?.(text, turn);
        if (error) return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error };
        return { text: script.reviews[turn] ?? approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
  return { state, saved, coderPrompts, reviewerPrompts, plannerPrompts, adjudications, events, runsRoot, fx };
}
/** Approval of the repaired candidate: criteria judged unmet on an earlier diff need no reversal, every criterion is assessed. */
const approveAfterRepair = verdict("approve", ALL_MET, []);
const has = (events: Array<{ type: string }>, type: string) => events.some((e) => e.type === type);
const reconciliations = (prompts: string[]) => prompts.filter((p) => p.startsWith("Requirement consistency check."));
const completions = (prompts: string[]) => prompts.filter((p) => p.startsWith("Complete these missing or unsupported assessments"));
/** Criteria 1-3 assessed, the standard criteria 4 and 5 left out: the live initial answer assessed 8 of 10. */
const partial = (kind: "approve" | "revise", maps: Maps, unmet: number[], findings: unknown[] = [], ids = [1, 2, 3]) => json({
  verdict: kind, summary: kind === "approve" ? "ok" : "wrong", issues: [],
  criteria: ids.map((id) => ({ id, met: !unmet.includes(id), evidence: "checked", ...(maps[id] ? { requirements: maps[id] } : {}) })),
  findings,
});
/** A completion answer that assesses only the requested criteria, as asked ("Complete these missing ... assessments"). */
const onlyStandard = partial("revise", {}, [], [], [4, 5]);

describe("live run 51713246416: a revision the controller already holds is not escalated for want of a restated final verdict", () => {
  it("replays the live sequence: omitted criteria, completion answers that assess only what was asked, a split requirement and a confirmed defect; the defect reaches the coder in round 1", async () => {
    const { state, coderPrompts, reviewerPrompts, events } = await run({ mode: "probe", values: ["42 extra", "42"], reviews: [
      partial("revise", CONTRADICTORY, [3], [REAL]), onlyStandard, onlyStandard, onlyStandard,
    ] });
    // Round 1: the review, one completion turn, then the existing reconciliation turn; no restated final verdict is requested.
    expect(reviewerPrompts[1]).toMatch(/^Complete these missing or unsupported assessments/);
    expect(reviewerPrompts[2]).toMatch(/^Requirement consistency check\./);
    expect(has(events, "review-assessment-escalated")).toBe(false);
    expect(state.reviews[0]!.escalation).toBeUndefined();
    expect(coderPrompts.length).toBeGreaterThanOrEqual(2);
    expect(coderPrompts[1]).toContain("value.txt has text after 42");
  });

  it("closes the gaps with one completion turn and sends the defect to the coder (completion answers assess only the requested criteria)", async () => {
    const { state, coderPrompts, reviewerPrompts, events } = await run({ values: ["42 extra", "42"], reviews: [partial("revise", CONSISTENT_UNMET, [2, 3], [REAL]), onlyStandard, approveAfterRepair] });
    expect(completions(reviewerPrompts)).toHaveLength(1);
    expect(has(events, "review-assessment-escalated")).toBe(false);
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value.txt has text after 42");
    expect(state.outcome, JSON.stringify(state.reviews.map((r) => r.escalation))).toBe("success");
  });

  it("keeps the recorded assessments when a completion answer restates the whole matrix with a preserved criterion flipped", async () => {
    const flipped = verdict("revise", CONSISTENT_UNMET, [2, 3, 1]);
    const { state, coderPrompts } = await run({ values: ["42 extra", "42"], reviews: [partial("revise", CONSISTENT_UNMET, [2, 3], [REAL]), flipped, approveAfterRepair] });
    expect(state.reviews[0]!.criteria?.find((c) => c.id === 1)?.met).toBe(true);
    expect(coderPrompts).toHaveLength(2);
    expect(state.outcome).toBe("success");
  });

  /*
  FNXC:AutonomousRunReviewConvergence 2026-12-25-06:15:
  R9-N1 (DealSpec#23 8058100372): the L4 routing applies when the contradiction was not insisted on (the live sequence above: the reconciliation answer restated nothing).
  When the reviewer restates the same contradiction after the reconciliation request, the controller's consistency check holds it unresolved and the finding behind it is withheld, even when its reproduction fails: nothing reaches the coder from it and nothing is approved.
  */
  it("routes a confirmed defect on criteria left contested when the reconciliation answer restates nothing (L4)", async () => {
    const { state, coderPrompts, reviewerPrompts, events } = await run({ mode: "probe", values: ["42 extra", "42"], reviews: [contradictory(REAL), partial("revise", {}, [], [], [4, 5])] });
    expect(reconciliations(reviewerPrompts)).toHaveLength(1);
    expect(state.reviews[0]!.requirementConsistency).toMatchObject({ restated: false });
    expect(has(events, "review-inconsistent-repair")).toBe(true);
    expect(has(events, "review-inconsistent-withheld")).toBe(false);
    expect(coderPrompts[1]).toContain("value.txt has text after 42");
    // The contested criteria stay unmet: the round cannot approve.
    expect(state.reviews[0]!.criteria?.filter((c) => c.id === 2 || c.id === 3).every((c) => !c.met)).toBe(true);
  });

  it("control (N1x): withholds a confirmed finding behind a contradiction the reviewer restates after the reconciliation request, keeps it open, and approves nothing", async () => {
    const { state, saved, coderPrompts, reviewerPrompts, adjudications, events } = await run({ mode: "probe", values: ["42 extra"], reviews: [contradictory(REAL), contradictory(REAL)] });
    expect(reconciliations(reviewerPrompts)).toHaveLength(1);
    const consistency = saved.reviews[0]!.requirementConsistency!;
    expect(consistency).toMatchObject({ restated: true, routedFindings: [], withheldFindings: ["R1k-F1"] });
    expect(consistency.unresolved.map((c) => c.requirement)).toEqual(["S-002"]);
    expect(has(events, "review-inconsistent-withheld")).toBe(true);
    expect(has(events, "review-inconsistent-repair")).toBe(false);
    // Not routed: the coder never sees the finding behind the insisted contradiction.
    expect(coderPrompts).toHaveLength(1);
    // Not discarded: it stays a controller-reproduced open finding of the round, disclosed as outstanding, and the contested criteria stay unmet.
    expect(saved.reviews[0]!.findings!.find((f) => f.id === "R1k-F1")).toMatchObject({ validation: { status: "confirmed" } });
    expect(saved.status!.outstanding.some((item) => item.startsWith("open finding R1k-F1 (major, reproduced by the controller"))).toBe(true);
    expect(saved.status!.review).toBe("disputed");
    expect(saved.reviews[0]!.criteria?.filter((c) => c.id === 2 || c.id === 3).every((c) => !c.met)).toBe(true);
    expect(saved.reviews[0]!.escalation).toContain("S-002 met under criteria 2 and unmet under criteria 3");
    // No unsupported approval, and bounded: one review, one reconciliation turn, no adjudication, no further round.
    expect(state.approval).toBeUndefined();
    expect(state.outcome).toBe("review_escalated");
    expect(reviewerPrompts).toHaveLength(2);
    expect(adjudications).toHaveLength(0);
  });

  it("an insisted contradiction withholds only the finding behind it: an unrelated controller-confirmed defect still reaches the coder", async () => {
    const MARKER = { id: "F2", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt is missing its marker line",
      expected: "a marker line", actual: "no marker", reproduction: "grep -q marker value.txt", acceptance: "value.txt has a marker line" };
    const both = verdict("revise", CONTRADICTORY, [1, 3], { findings: [REAL, MARKER] });
    const { saved, coderPrompts, reviewerPrompts, adjudications, events } = await run({ mode: "probe", values: ["42 extra", "42 extra"], reviews: [both, both] });
    expect(reconciliations(reviewerPrompts)).toHaveLength(1);
    expect(saved.reviews[0]!.requirementConsistency).toMatchObject({ restated: true, routedFindings: ["R1k-F2"], withheldFindings: ["R1k-F1"] });
    expect(has(events, "review-inconsistent-repair")).toBe(true);
    expect(coderPrompts[1]).toContain("missing its marker line");
    expect(coderPrompts[1]).not.toContain("value.txt has text after 42");
    expect(saved.approval).toBeUndefined();
    expect(adjudications).toHaveLength(0);
  });

  it("control: a wrong candidate is never approved when the reviewer omits criteria and approves", async () => {
    const { state } = await run({ values: ["42 extra"], reviews: [partial("approve", ALL_MET, []), onlyStandard, onlyStandard, onlyStandard] });
    expect(state.approval).toBeUndefined();
  });

  it("control: criteria still unassessed after the completion turns block approval", async () => {
    const { state } = await run({ values: ["42"], reviews: [partial("approve", ALL_MET, []), partial("approve", ALL_MET, [], [], [4]), partial("approve", ALL_MET, [], [], [4])] });
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
  });

  it("control: an omitted-criteria approval completed by explicit met assessments approves only a correct candidate", async () => {
    const { state, reviewerPrompts } = await run({ values: ["42"], reviews: [partial("approve", ALL_MET, []), partial("approve", {}, [], [], [4, 5])] });
    expect(state.outcome, String(state.failureReason)).toBe("success");
    expect(completions(reviewerPrompts)).toHaveLength(1);
  });
});
