/**
 * FNXC:AutonomousRunSpecFidelity 2026-12-24-20:25:
 * Round 6 N1 (live run 51557681503): the planner cited one type-independent requirement (S-009, header-only input) in two type-specific criteria.
 * The reviewer then marked it met under one criterion and unmet under the other, judging the same probe, input and output. Its finding, which no requirement text supports, drove corrective coding.
 * Real pipeline runs with scripted sessions pin the requirement-consistency mechanism (spec-fidelity.ts): one verdict may not judge the same requirement both met and unmet unless it names the condition that differs.
 * The same reviewer gets one reconciliation turn; an unresolved contradiction blocks approval and routes only independently confirmed findings outside it.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { parseReview, REQUIREMENT_REVIEW_NOTE, STANDARD_CRITERIA } from "../prompts.js";
import { inventoryPlanningSection, buildRequirementInventory } from "../requirement-inventory.js";
import { consistencyNote, parseDistinctions, requirementConflicts, settledJudgements } from "../spec-fidelity.js";
import { valueFixture } from "./value-cli-fixture.js";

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
const reconciliations = (prompts: string[]) => prompts.filter((p) => p.startsWith("Requirement consistency check."));
const has = (events: Array<{ type: string }>, type: string) => events.some((e) => e.type === type);

describe("requirement conflicts (deterministic detection)", () => {
  const parsed = (maps: Maps, unmet: number[]) => parseReview(verdict(unmet.length ? "revise" : "approve", maps, unmet), CRITERIA).criteria;

  it("finds a requirement marked met under one criterion and unmet under another", () => {
    expect(requirementConflicts(parsed(CONTRADICTORY, [3]))).toEqual([{ requirement: "S-002", met: [2], unmet: [3] }]);
  });

  it("negative controls: consistent judgements, a requirement cited once, and criteria without maps are not conflicts", () => {
    expect(requirementConflicts(parsed(ALL_MET, []))).toEqual([]);
    expect(requirementConflicts(parsed(CONSISTENT_UNMET, [2, 3]))).toEqual([]);
    expect(requirementConflicts(parsed({ 2: { "S-001": false }, 3: { "S-003": true } }, [2]))).toEqual([]);
    expect(requirementConflicts(parsed({}, [3]))).toEqual([]);
  });

  it("accepts only a distinction that names a concrete difference and covers every criterion of the conflict", () => {
    expect(parseDistinctions([{ requirement: "S-002", criteria: [2, 3], difference: LONG }])).toHaveLength(1);
    expect(parseDistinctions([{ requirement: "S-002", criteria: [2, 3], difference: "different" }])).toEqual([]);
    expect(parseDistinctions([{ requirement: "S-002", criteria: [3], difference: LONG }])).toEqual([]);
    expect(parseDistinctions("S-002 differs")).toEqual([]);
  });

  it("records how each conflict ended, for later rounds, and keeps that note bounded", () => {
    const conflict = { requirement: "S-002", met: [2], unmet: [3] };
    expect(settledJudgements([conflict], parsed(ALL_MET, []), [])).toEqual([{ requirement: "S-002", criteria: [2, 3], judgement: "met" }]);
    expect(settledJudgements([conflict], parsed(CONTRADICTORY, [3]), [])).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => ({ round: i + 1, requirementConsistency: { conflicts: [], restated: true, distinctions: [], unresolved: [], routedFindings: [], settled: [{ requirement: `S-${i}`, criteria: [2, 3], judgement: "met" as const }] } }));
    expect(consistencyNote(many).split("\n").filter((l) => l.startsWith("- round"))).toHaveLength(8);
    expect(consistencyNote([{ round: 1 }])).toBe("");
  });

  it("tells the reviewer and the planner that the verbatim requirement text governs over criterion wording", () => {
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/verbatim requirement text governs over the criterion wording/);
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/same judgement for the same behaviour/);
    expect(inventoryPlanningSection(buildRequirementInventory(TASK))).toMatch(/add no obligation the text does not state and leave choices it leaves open to the implementation/);
  });
});

describe("pipeline: contradictory requirement judgements in one verdict (N1)", () => {
  it("reproduces N1 and asks the same reviewer once to reconcile; the withdrawn unsupported finding never reaches the coder", async () => {
    const r = await run({ reviews: [contradictory(UNSUPPORTED), reconciledApprove] });
    expect(r.state.outcome, JSON.stringify(r.state.reviews.at(-1)?.escalation ?? r.state.failureReason)).toBe("success");
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
    expect(r.reviewerPrompts[1]).toContain(`S-002, verbatim: "${S002}"`);
    expect(r.reviewerPrompts[1]).toContain("marked met under criteria 2");
    expect(r.reviewerPrompts[1]).toContain("marked unmet under criteria 3");
    // The reversal guard is carried into the reconciliation turn.
    expect(r.reviewerPrompts[1]).toContain('"reversals"');
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.state.reviews[0]?.requirementConsistency).toMatchObject({ restated: true, unresolved: [], settled: [{ requirement: "S-002", judgement: "met" }] });
    // Persisted in state.json: the decision is reconstructible without logs or exchanges.
    expect(r.saved.reviews[0]?.requirementConsistency).toMatchObject({ conflicts: [{ requirement: "S-002", met: [2], unmet: [3] }], restated: true, unresolved: [], settled: [{ requirement: "S-002", criteria: [2, 3], judgement: "met" }] });
  });

  it("blocks approval when the contradiction survives reconciliation, and escalates without coding when nothing outside it is confirmed", async () => {
    const r = await run({ reviews: [contradictory(UNSUPPORTED), contradictory(UNSUPPORTED)] });
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.state.approval).toBeUndefined();
    expect(r.coderPrompts).toHaveLength(1);
    const last = r.state.reviews.at(-1)!;
    expect(last.escalation).toContain("S-002 met under criteria 2 and unmet under criteria 3");
    expect(last.criteria?.filter((c) => c.id === 2 || c.id === 3).every((c) => !c.met)).toBe(true);
    expect(last.requirementConsistency?.unresolved).toEqual([{ requirement: "S-002", met: [2], unmet: [3] }]);
    expect(r.saved.reviews.at(-1)).toMatchObject({ escalation: expect.stringContaining("S-002"), requirementConsistency: { restated: true, unresolved: [{ requirement: "S-002", met: [2], unmet: [3] }], routedFindings: [] } });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
  });

  it("does not let a reconciliation answer approve a criterion it first judged unmet without a reversal reason", async () => {
    const r = await run({ reviews: [contradictory(UNSUPPORTED), approve] });
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.state.approval).toBeUndefined();
    expect(r.state.reviews[0]?.requirementConsistency?.restated).toBe(false);
  });

  it("accepts a stated distinction (different conditions) without a reconciliation turn: the finding is acted on", async () => {
    const r = await run({ reviews: [verdict("revise", CONTRADICTORY, [3], { findings: [UNSUPPORTED], distinctions: [{ requirement: "S-002", criteria: [2, 3], difference: LONG }] }), reconciledApprove], values: ["42", "42"] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(0);
    expect(r.coderPrompts).toHaveLength(2);
    expect(r.state.reviews[0]?.requirementConsistency).toMatchObject({ unresolved: [], settled: [{ requirement: "S-002", judgement: "distinct", difference: LONG }] });
    expect(r.state.outcome).toBe("success");
  });

  it("does not accept an unexplained distinction: a bare assertion still gets the reconciliation turn", async () => {
    const r = await run({ reviews: [verdict("revise", CONTRADICTORY, [3], { findings: [UNSUPPORTED], distinctions: [{ requirement: "S-002", criteria: [2, 3], difference: "different" }] }), reconciledApprove] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.state.outcome).toBe("success");
  });

  it("negative control: a real defect judged consistently goes to the coder at once, with no reconciliation turn", async () => {
    const r = await run({ reviews: [verdict("revise", CONSISTENT_UNMET, [2, 3], { findings: [REAL] }), approve], values: ["42 extra", "42"] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(0);
    expect(r.coderPrompts).toHaveLength(2);
    expect(r.coderPrompts[1]).toContain("value.txt has text after 42");
    expect(r.state.reviews[0]?.requirementConsistency).toBeUndefined();
    expect(r.state.outcome).toBe("success");
  });

  it("keeps a real defect when reconciliation resolves the contradiction toward unmet, and later rounds are told the settled judgement", async () => {
    const r = await run({ reviews: [contradictory(REAL), verdict("revise", CONSISTENT_UNMET, [2, 3], { findings: [REAL] }), approve], values: ["42 extra", "42"] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
    expect(r.coderPrompts).toHaveLength(2);
    expect(r.coderPrompts[1]).toContain("value.txt has text after 42");
    expect(r.state.reviews[0]?.requirementConsistency?.settled).toEqual([{ requirement: "S-002", criteria: [2, 3], judgement: "unmet" }]);
    // The corrected judgement propagates: the next round's review prompt carries it.
    expect(r.reviewerPrompts[2]).toContain("Earlier rounds reconciled these requirement judgements");
    expect(r.reviewerPrompts[2]).toContain("round 1: S-002 (criteria 2, 3) judged unmet under every criterion");
    expect(r.state.outcome).toBe("success");
  });

  it("negative control: an untraced plan (no inventory) is never reconciled", async () => {
    const r = await run({ reviews: [contradictory(UNSUPPORTED), approve], obligations: ["value.txt holds the number 42", "value.txt ends with one newline"], values: ["42", "42"] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(0);
  });

  /*
  FNXC:AutonomousRunReviewConvergence 2026-12-25-03:36:
  Live run 51713246416: a two-clause requirement marked met under one criterion and unmet under another made both criteria "contested", and the contested filter dropped every controller-confirmed finding on them, so no defect reached the coder.
  A controller-confirmed finding now reaches the coder whether or not its criterion is contested; a finding that quotes no requirement carries the "normative basis not established" label, so the coder corrects it only if the task requires it and otherwise disputes it, and the single binding adjudication decides.
  The contested criteria stay unmet, so nothing is approved on the contradictory verdict.
  */
  it("routes every independently confirmed finding, including one on the contradictory criterion, with the normative label on the unquoted one", async () => {
    const elsewhere = { id: "F2", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt is missing its marker line",
      expected: "a marker line", actual: "no marker", reproduction: "grep -q marker value.txt", acceptance: "value.txt has a marker line" };
    const both = verdict("revise", CONTRADICTORY, [1, 3], { findings: [UNSUPPORTED, elsewhere] });
    const r = await run({ mode: "probe", reviews: [both, both] });
    expect(has(r.events, "review-inconsistent-repair")).toBe(true);
    expect(r.state.reviews[0]?.requirementConsistency?.routedFindings).toEqual(["R1k-F1", "R1k-F2"]);
    expect(r.saved.reviews[0]?.requirementConsistency?.routedFindings).toEqual(["R1k-F1", "R1k-F2"]);
    expect(r.coderPrompts[1]).toContain("missing its marker line");
    expect(r.coderPrompts[1]).toContain("written in words");
    expect(r.coderPrompts[1]).toContain("Normative basis not established");
    expect(r.state.approval).toBeUndefined();
  });

  it("lets the coder dispute a routed contested finding that no requirement states; the adjudicator dismisses it once and the run returns to a fresh review", async () => {
    const dispute = `The value is correct.\n${json({ dispute: { findings: ["F1"], objection: "S-002 requires the number 42; the finding demands the words forty-two, which no requirement states.", specQuote: S002, evidence: ["cat value.txt printed 42"] } })}\nSTATUS: BLOCKED: disputed finding`;
    const ruling = json({ rulings: [{ finding: "R1k-F1", decision: "dismiss", basis: S002, rationale: "S-002 requires the number 42, not words" }] });
    const r = await run({ mode: "probe", reviews: [contradictory(UNSUPPORTED), contradictory(UNSUPPORTED), verdict("revise", ALL_MET, [], { findings: [UNSUPPORTED] })], coder: ["Done.\nSTATUS: DONE", dispute, "Done.\nSTATUS: DONE"], rulings: [ruling] });
    expect(r.coderPrompts[1]).toContain("written in words");
    expect(r.adjudications).toHaveLength(1);
    expect(r.state.disputes?.[0]).toMatchObject({ status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] });
    // After the ruling a fresh review runs; the dismissed demand never reaches the coder again, even when the reviewer restates it.
    expect(r.reviewerPrompts[2]).toMatch(/^Assignment from the operator/);
    expect(r.coderPrompts.slice(2).some((p) => p.includes("written in words"))).toBe(false);
    expect(r.state.approval).toBeUndefined();
  });
});

describe("pipeline: interrupted reconciliation", () => {
  it("records no partial round when the reconciliation turn fails, and the resume reconciles once", async () => {
    const first = await run({ reviews: [contradictory(UNSUPPORTED)], reviewerError: (text) => (text.startsWith("Requirement consistency check.") ? "503 Service Unavailable: upstream overloaded" : undefined) });
    expect(first.state.outcome).toBe("failed");
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.saved.reviews).toHaveLength(0);
    expect(resumeDisposition(first.saved).resumable).toBe(true);

    const second = await run({ reviews: [contradictory(UNSUPPORTED), reconciledApprove], runId: first.state.runId, runsRoot: first.runsRoot }, first.fx);
    expect(reconciliations(second.reviewerPrompts)).toHaveLength(1);
    expect(second.state.reviews).toHaveLength(1);
    expect(second.state.outcome).toBe("success");
  });
});

/*
The consistency check only sees a verdict that contradicts itself. A wrong judgement given consistently (S-002 unmet under both criteria for an unsupported expectation) is the coder's to challenge, and N2's binding adjudication decides it; the two mechanisms compose without a second adjudication path.
*/
describe("pipeline: interaction with binding adjudication (N2)", () => {
  const dispute = (specQuote = S002) => `The value is correct.\n${json({ dispute: { findings: ["F1"], objection: "S-002 requires the number 42; the finding demands the words forty-two, which no requirement states.", specQuote, evidence: ["cat value.txt printed 42"] } })}\nSTATUS: BLOCKED: disputed finding`;
  const ruling = (decision: string, finding = "R1-F1") => json({ rulings: [{ finding, decision, basis: S002, rationale: "decided against the requirement text" }] });
  const consistentWrong = verdict("revise", CONSISTENT_UNMET, [2, 3], { findings: [{ ...UNSUPPORTED, criteria: [2, 3] }] });

  it("lets the coder correctly challenge a consistently judged unsupported finding: the adjudicator dismisses it once and the run resumes", async () => {
    const r = await run({ reviews: [consistentWrong, reconciledApproveAll], coder: ["Done.\nSTATUS: DONE", dispute()], rulings: [ruling("dismiss")] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(0);
    expect(r.adjudications).toHaveLength(1);
    expect(r.state.disputes?.[0]).toMatchObject({ status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] });
    expect(r.state.outcome, JSON.stringify(r.state.reviews.at(-1)?.escalation ?? r.state.failureReason)).toBe("success");
  });

  it("does not let a later reconciliation route a dismissed finding back to the coder or open a second adjudication", async () => {
    const reraised = contradictory(UNSUPPORTED);
    const r = await run({ reviews: [consistentWrong, reraised, verdict("revise", CONTRADICTORY, [3], { findings: [UNSUPPORTED] })], coder: ["Done.\nSTATUS: DONE", dispute()], rulings: [ruling("dismiss")] });
    expect(r.adjudications).toHaveLength(1);
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
    expect(r.state.approval).toBeUndefined();
    expect(r.coderPrompts.slice(2).some((p) => p.includes("written in words"))).toBe(false);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.state.reviews.at(-1)?.escalation).toContain("S-002 met under criteria 2 and unmet under criteria 3");
  });
});

/*
FNXC:AutonomousRunSpecFidelity 2026-12-24-20:42:
Claude 2's N1 interface item 4 (DealSpec#23 8045297838): the live 51557681503 shape. Criteria 3 (numeric) and 4 (text) both cite the header-only requirement S-009 with criterion 7.
The reviewer marked it met under 3 and 7 and unmet under 4 for the same header-only input, with the finding "Header-only columns are always summarized as numeric".
The requirement texts are the assignment's own sentences from the run log; the scripted coder and candidate are the shared value fixture, because the mechanism under test is the controller's, not csvstats behaviour.
*/
describe("pipeline: the live 51557681503 shape (criteria 3 and 4, header-only input)", () => {
  const LIVE = [
    "Write a CSV summary command.",
    "",
    "- A column is numeric when every non-missing value parses as a number (int or float). A value is missing when it is empty or only whitespace.",
    "- For a numeric column print: count of non-missing values, missing count, min, max and mean.",
    "- For a text column print: count of non-missing values, missing count, number of distinct values and the most frequent value.",
    "- A missing file, or a file with no header row, prints a clear error to stderr and exits with status 2. A header-only file prints counts of 0 and no min/max/mean (null in JSON).",
  ].join("\n");
  const inventory = buildRequirementInventory(LIVE);
  const id = (start: string) => inventory.find((i) => i.text.startsWith(start))!.id;
  const [INTRO, TYPE, NUM, TEXT, ERR] = [id("Write a CSV"), id("A column is numeric"), id("For a numeric column"), id("For a text column"), id("A missing file")];
  const obligations = [
    `[${INTRO}, ${TYPE}] Column typing follows the numeric rule`,
    `[${NUM}, ${ERR}] Numeric-column summaries; a header-only file produces zero counts and no min/max/mean (null in JSON)`,
    `[${TEXT}, ${ERR}] Text-column summaries; header-only input yields zero counts and null-equivalent summary values where applicable`,
    `[${ERR}] Missing file and no-header-row errors exit with status 2`,
  ];
  // Plan criteria: 1 operator check, then obligations 2-5; the live criteria 3 and 4 are 3 and 4 here, criterion 7 is 5.
  const criteriaOf = [OPERATOR_CHECK, ...obligations, ...STANDARD_CRITERIA];
  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-25-01:53:
  L2: criterion 3 qualifies JSON in a parenthetical, so a met judgement must cover the default output too; the former shared evidence ("prints counts 0 and nulls") named neither mode and is now an evidence gap (outputModeCoverageGap).
  The scripted reviewer states both modes, as a compliant reviewer must; the N1 reconciliation under test is unchanged.
  */
  const liveVerdict = (kind: "approve" | "revise", errUnder4: boolean, extra: Record<string, unknown> = {}) => json({
    verdict: kind, summary: kind === "approve" ? "ok" : "text header-only semantics not met", issues: [],
    criteria: criteriaOf.map((_, i) => ({ id: i + 1, met: kind === "approve" || i + 1 !== 4, evidence: "header-only file: the default text output prints counts 0 and no min/max/mean; JSON prints nulls",
      ...(i + 1 === 2 ? { requirements: { [INTRO]: true, [TYPE]: true } } : i + 1 === 3 ? { requirements: { [NUM]: true, [ERR]: true } } : i + 1 === 4 ? { requirements: { [TEXT]: true, [ERR]: errUnder4 } } : i + 1 === 5 ? { requirements: { [ERR]: true } } : {}) })),
    findings: [], ...extra,
  });
  const R2F1 = { id: "F1", severity: "major", kind: "reproducible", criteria: [4], file: "value.txt", line: 1, summary: "Header-only columns are always summarized as numeric, so text-column header-only semantics are not met",
    expected: "a text summary for an empty column", actual: "numeric nulls", reproduction: "grep -q text value.txt", acceptance: "header-only text columns get a text summary" };

  it("detects the contradiction and reconciles it against the verbatim header-only requirement instead of coding the unsupported finding", async () => {
    expect(ERR).toBeDefined();
    const reconciled = liveVerdict("approve", true, { reversals: [{ criterion: 4, evidence: `${ERR} specifies the header-only output (counts of 0, no min/max/mean) whatever the column type; R1-F1's text summary is required by no requirement.` }] });
    const r = await run({ task: LIVE, obligations, reviews: [liveVerdict("revise", false, { findings: [R2F1] }), reconciled] });
    expect(reconciliations(r.reviewerPrompts)).toHaveLength(1);
    expect(r.reviewerPrompts[1]).toContain(`${ERR}, verbatim: "A missing file, or a file with no header row, prints a clear error to stderr and exits with status 2. A header-only file prints counts of 0 and no min/max/mean (null in JSON)."`);
    expect(r.reviewerPrompts[1]).toContain("marked met under criteria 3");
    expect(r.reviewerPrompts[1]).toContain("marked unmet under criteria 4");
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.saved.reviews[0]?.requirementConsistency).toMatchObject({ conflicts: [{ requirement: ERR, met: [3, 5], unmet: [4] }], restated: true, unresolved: [] });
    expect(r.state.outcome, JSON.stringify(r.state.reviews.at(-1)?.escalation ?? r.state.failureReason)).toBe("success");
  });
});
