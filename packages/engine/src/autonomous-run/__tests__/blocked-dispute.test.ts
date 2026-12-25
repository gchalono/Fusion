/**
 * FNXC:AutonomousRunDispute 2026-12-24-10:40:
 * N2 (DealSpec#23 comment 8028960879, live run 51557681503 on 7be8f13f): after a reviewer finding that contradicted the task, the coder answered the revision with `STATUS: BLOCKED` and a correct objection, and the run ended `blocked` (not resumable) with no adjudication.
 * Real pipeline runs with scripted sessions pin the binding single-adjudication mechanism (disputes.ts): a valid objection is routed once to a fresh adjudicator with the task, finding, objection and evidence; dismissal retires the finding, uphold requires a correction, unresolved escalates without delivery.
 * Covered: valid objections (structured and after the one challenge), invalid objections, legitimate blockers, upheld findings corrected or re-disputed, unresolved and malformed rulings, interrupted adjudication, and a reviewer re-raising a dismissed finding under a new label.
 * The adjudicator is the reviewer role answering a prompt that starts "Dispute adjudication."; every other reviewer prompt is an ordinary review turn.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { renderReport } from "../report.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const CRITERIA = 2 + STANDARD_CRITERIA.length;
const CRITERION = "value.txt contains exactly 42";
const STRICT = "grep -qx 42 value.txt";
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const plan = (verify: string) => json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: [CRITERION], verifyCommand: verify, installCommand: null, differential: null });
const criteria = (unmet: number[]) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
/*
FNXC:AutonomousRunSpecCheck 2026-12-25-20:51:
LV10-1: a confirmed finding that quotes no task text is now checked by the controller (single binding adjudication) before the coder sees it, so a coder dispute arises only for findings that quote task text, possibly misapplied. These fixtures therefore quote the criterion verbatim ("basis"); the unquoted path is the L3 block below and spec-check.test.ts.
*/
/** Reproducible finding whose expectation (43) contradicts the task (42) while quoting the requirement it misreads; its reproduction fails on the correct candidate, so the controller confirms it. Confirmation is not proof of a requirement. */
const WRONG = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt must contain 43",
  expected: "43", actual: "42", reproduction: "grep -qx 43 value.txt", acceptance: "value.txt contains exactly 43", basis: CRITERION };
/** A genuine defect: extra text after 42 violates "exactly 42". */
const REAL = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt has text after 42",
  expected: "42", actual: "42 extra", reproduction: STRICT, acceptance: CRITERION, basis: CRITERION };
const revise = (...findings: unknown[]) => json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1]), issues: [], findings });
const approve = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [] });
/** Approval of the byte-identical diff an earlier round rejected: the reversal guard requires explicit evidence, here the binding dismissal. */
const approveAfterDismissal = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
  reversals: [{ criterion: 1, evidence: "Adjudication D1 dismissed R1-F1 as not required by the task; cat value.txt prints exactly 42, which is what criterion 1 requires." }] });
const dispute = (specQuote = CRITERION, findings = ["F1"]) =>
  `The value is correct.\n${json({ dispute: { findings, objection: "The task requires exactly 42; the finding demands 43, which contradicts it.", specQuote, evidence: ["cat value.txt printed 42"] } })}\nSTATUS: BLOCKED: disputed finding`;
const ruling = (decision: string, basis: string | undefined = CRITERION, finding = "R1-F1") =>
  json({ rulings: [{ finding, decision, ...(basis ? { basis } : {}), rationale: "decided against the task text" }] });
const DONE = "Done.\nSTATUS: DONE";

type Script = { coder: string[]; values?: string[]; reviews?: string[]; rulings?: string[]; verify?: string; runId?: string; runsRoot?: string; adjudicatorError?: string; reviewerErrorAt?: number; reviewMode?: "static" | "probe" };

async function run(script: Script, fx = valueFixture({ criteria: [CRITERION], bare: false })) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const adjudications: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const verify = script.verify ?? STRICT;
  const runsRoot = script.runsRoot ?? mkdtempSync(join(tmpdir(), "fusion-blocked-dispute-"));
  const values = script.values ?? ["42"];
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: verify,
    ...(script.reviewMode ? { reviewMode: script.reviewMode } : {}),
    ...(script.runId ? { runId: script.runId } : {}),
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: plan(verify), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          writeFileSync(join(options.cwd, "value.txt"), `${values[Math.min(turn, values.length - 1)]}\n`);
          return { text: script.coder[Math.min(turn, script.coder.length - 1)], stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (text.startsWith("Dispute adjudication.")) {
          const turn = adjudications.push(text) - 1;
          if (script.adjudicatorError) return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: script.adjudicatorError };
          return { text: script.rulings?.[turn] ?? ruling("unresolved", undefined), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        if (turn === script.reviewerErrorAt) return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: "503 Service Unavailable: upstream overloaded" };
        return { text: script.reviews?.[turn] ?? approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent),
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
  return { state, saved, coderPrompts, reviewerPrompts, adjudications, events, runsRoot, fx };
}

describe("a valid objection to a reviewer finding (N2)", () => {
  it("is adjudicated once by a fresh reviewer with the task, finding, objection and evidence; a dismissal retires the finding and the correct candidate passes ordinary review", async () => {
    const { state, coderPrompts, reviewerPrompts, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG), approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(state.outcome).toBe("success");
    expect(adjudications).toHaveLength(1);
    for (const part of [VALUE_TASK, CRITERION, "value.txt must contain 43", "Reviewer expects: 43", "grep -qx 43 value.txt", "contradicts it", "cat value.txt printed 42"]) expect(adjudications[0]).toContain(part);
    // The revision told the coder how to dispute; after the dismissal no coder turn was needed.
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain('"dispute"');
    // The reviewer that raised the finding is not the adjudicator, and the next review is told the finding is settled; a dismissal itself never approves.
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("DISMISSED");
    expect(state.disputes).toEqual([expect.objectContaining({ id: "D1", round: 1, status: "settled", rulings: [expect.objectContaining({ findingId: "R1-F1", decision: "dismiss", basis: CRITERION })] })]);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["dispute-raised", "dispute-adjudication", "dispute-settled"]));
    expect(state.approval?.round).toBe(2);
    expect(renderReport(state)).toContain("## Disputed findings and binding adjudications");
  });

  it("reproduces the live shape: an unstructured BLOCKED objection gets one challenge, then the structured dispute is adjudicated instead of ending the run blocked", async () => {
    const { state, coderPrompts, adjudications, events } = await run({ coder: [DONE, "STATUS: BLOCKED: reviewer finding F1 requires 43, which contradicts acceptance criterion 1", dispute()], reviews: [revise(WRONG), approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(state.outcome).not.toBe("blocked");
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(3);
    expect(events.filter((e) => e.type === "dispute-challenge")).toHaveLength(1);
    expect(adjudications).toHaveLength(1);
  });

  it("a reviewer re-raising the dismissed finding under a new label and new wording is retired, never reaches the coder and is never adjudicated again", async () => {
    // Same check as the dismissed finding; only the reviewer's label, summary and phrasing of the expectation changed.
    const relabelled = { ...WRONG, id: "F9", summary: "value must be forty-three", expected: "forty-three" };
    const { state, coderPrompts, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG), revise(relabelled), approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(events.some((e) => e.type === "finding-retired")).toBe(true);
    expect(coderPrompts).toHaveLength(2);
    expect(state.approval).toBeDefined();
    expect(state.outcome).toBe("success");
  });

  it("a dismissed claim re-raised with a different check and wording reaches the coder's second dispute, whose adjudicator is given the earlier binding ruling to apply", async () => {
    // Settlement keys cannot match a different command body; the second adjudication carries the first as binding precedent instead of deciding from scratch.
    // The adjudicator answers with the reviewer's label (F9); the controller's id for the restated finding is R2-F1.
    const restated = { ...WRONG, id: "F9", summary: "value must be forty-three", expected: "forty-three", reproduction: "test \"$(cat value.txt)\" = 43" };
    const { state, adjudications } = await run({ coder: [DONE, dispute(), dispute(CRITERION, ["F9"])], reviews: [revise(WRONG), revise(restated), approve], rulings: [ruling("dismiss"), ruling("dismiss", CRITERION, "F9")] });
    expect(adjudications).toHaveLength(2);
    expect(adjudications[0]).not.toContain("Binding rulings already made");
    for (const part of ["Binding rulings already made in this run", "D1/R1-F1", "value.txt must contain 43", "DISMISS", "give it that ruling unchanged"]) expect(adjudications[1]).toContain(part);
    expect(state.outcome).toBe("success");
  });
});

describe("execution after a dismissal", () => {
  it("a genuinely new defect found on the deliberately unchanged diff goes to the coder as an ordinary revision: no stall, no redesign replaying the dismissed finding", async () => {
    const { state, coderPrompts, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42 extra", "42"], coder: [DONE, dispute(VALUE_TASK), DONE], reviews: [revise(WRONG), revise(REAL), approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(state.stagnation).toBeUndefined();
    expect(state.redesignRounds ?? 0).toBe(0);
    expect(events.some((e) => e.type === "stalled")).toBe(false);
    // The default two review rounds: the dismissed finding's round does not starve the coder of a round for the new defect.
    expect(events.some((e) => e.type === "review-grace" && e.message.includes("dismissed"))).toBe(true);
    expect(coderPrompts).toHaveLength(3);
    expect(coderPrompts[2]).toContain("value.txt has text after 42");
    expect(coderPrompts[2]).not.toContain("value.txt must contain 43");
    expect(state.outcome).toBe("success");
  });

  it("a plain approval of the unchanged diff after a dismissal is accepted: the binding adjudication is the new evidence for criteria whose only grounds were dismissed findings", async () => {
    // The reviewer approves without a "reversals" entry; before, the same-diff reversal guard made this malformed (restate, then operator escalation) and the correct candidate was never delivered.
    const { state, reviewerPrompts, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG), approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(2);
    expect(events.some((e) => e.type === "reversal-settled-by-adjudication")).toBe(true);
    expect(state.approval?.round).toBe(2);
    expect(state.outcome).toBe("success");
  });

  it("the adjudication does not waive the reversal guard for a criterion that was also unmet on grounds no one disputed", async () => {
    // Criterion 2 was judged unmet with no finding; the dismissal of F1 (criterion 1) says nothing about it, so a plain approval stays malformed and escalates.
    const both = json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1, 2]), issues: ["criterion 2 is not demonstrated"], findings: [WRONG] });
    const { state, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [both, approve, approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    // Only criterion 2 still needs a reversal; criterion 1's earlier rejection rested solely on the dismissed finding.
    expect(events.some((e) => e.type === "review-malformed" && e.message.includes("approves criteria 2 that"))).toBe(true);
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
  });

  it("the controller's re-check of earlier confirmed reproductions skips a dismissed finding: its reproduction still fails on the correct, changed candidate, which does not relitigate the ruling", async () => {
    // Round 1 raises the contradictory F1 and the genuine F2; the coder fixes F2 (the diff changes) and disputes F1 alone, which is dismissed.
    const real2 = { ...REAL, id: "F2" };
    const { state, coderPrompts, reviewerPrompts, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42"], coder: [DONE, dispute()], reviews: [revise(WRONG, real2), approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    // Only F2 is re-checked, and it is resolved; the dismissed F1 (grep -qx 43 still fails) never becomes grounds again.
    expect(events.find((e) => e.type === "prior-findings-recheck")?.message).toMatch(/^0 of 1 /);
    expect(reviewerPrompts).toHaveLength(2);
    expect(coderPrompts).toHaveLength(2);
    expect(state.approval?.round).toBe(2);
    expect(state.outcome).toBe("success");
  });
});

/**
 * FNXC:AutonomousRunDispute 2026-12-24-20:21:
 * Round 6 audit: a repeated dispute must be distinguishable from a genuinely new defect. A dismissal settles one claim; it never immunizes later incorrect code, never approves a criterion that has independent grounds, and never approves the candidate.
 * Reconsideration stays bounded: once MAX_DISPUTES are used, a further valid objection is an unresolved dispute and escalates to the operator (no delivery), rather than a premature terminal BLOCKED.
 */
describe("repeated dispute versus new defect (round 6)", () => {
  const generic = { severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, expected: "exit status 0", actual: "exit status 1", basis: CRITERION };
  const NEWLINE = { ...generic, id: "F1", summary: "value.txt must not end with a newline", reproduction: "test $(wc -c < value.txt) -eq 2", acceptance: "value.txt has no trailing newline" };
  const TRAILING = { ...generic, id: "F1", summary: "value.txt has text after 42", reproduction: STRICT, acceptance: CRITERION };

  it("a genuine new defect stating the same generic expectation as a dismissed finding reaches the coder: the dismissal does not immunize later incorrect code", async () => {
    // The dispute turn regresses value.txt to "42 extra"; the next review reports it with the same file and the same generic expectation as the dismissed newline claim.
    const { state, coderPrompts, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42", "42 extra", "42"], coder: [DONE, dispute(), DONE], reviews: [revise(NEWLINE), revise(TRAILING), approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(events.some((e) => e.type === "finding-retired")).toBe(false);
    expect(coderPrompts).toHaveLength(3);
    expect(coderPrompts[2]).toContain("value.txt has text after 42");
    expect(state.approval?.round).toBe(3);
    expect(state.outcome).toBe("success");
  });

  it("once the dispute budget is spent, a further valid objection escalates to the operator instead of ending the run BLOCKED, and nothing is delivered", async () => {
    // The reviewer restates the dismissed demand with two different checks; each restatement is a new dispute, bounded by MAX_DISPUTES (two adjudications).
    const restatedA = { ...WRONG, id: "F9", summary: "value must be forty-three", expected: "forty-three", reproduction: "test \"$(cat value.txt)\" = 43" };
    const restatedB = { ...WRONG, id: "F8", summary: "the file should read 43", expected: "43 exactly", reproduction: "[ \"$(cat value.txt)\" = \"43\" ]" };
    const { state, adjudications } = await run({ coder: [DONE, dispute(), dispute(CRITERION, ["F9"]), dispute(CRITERION, ["F8"])], reviews: [revise(WRONG), revise(restatedA), revise(restatedB)], rulings: [ruling("dismiss"), ruling("dismiss", CRITERION, "F9")] });
    expect(adjudications).toHaveLength(2);
    expect(state.outcome).toBe("review_escalated");
    expect(state.failureReason).toContain("disputes");
    expect(state.approval).toBeUndefined();
    expect(state.pushed).toBeFalsy();
  });

  it("negative control: a criterion that also has an undisputed failing finding is not approved because another finding on it was dismissed", async () => {
    // F1 (contradicts the task) is dismissed; F2 (genuine, same criterion) is never disputed or fixed. Plain approvals of the unchanged diff must not deliver.
    const real2 = { ...REAL, id: "F2" };
    const { state, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra"], coder: [DONE, dispute(), DONE], reviews: [revise(WRONG, real2), approve, approve, approve, approve, approve], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(events.some((e) => e.type === "reversal-settled-by-adjudication")).toBe(false);
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
    expect(state.pushed).toBeFalsy();
  });

  it("a restart after the dismissal preserves the settled ruling: no second adjudication, no coder replay, and the dismissed finding stays settled", async () => {
    const first = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG)], rulings: [ruling("dismiss")], reviewerErrorAt: 1 });
    expect(first.state.outcome).toBe("failed");
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.saved.disputes).toEqual([expect.objectContaining({ id: "D1", status: "settled" })]);
    const relabelled = { ...WRONG, id: "F5", summary: "still expects 43" };
    const second = await run({ coder: [DONE], reviews: [revise(relabelled), approveAfterDismissal], runId: first.state.runId, runsRoot: first.runsRoot }, first.fx);
    expect(second.adjudications).toHaveLength(0);
    expect(second.coderPrompts).toHaveLength(0);
    expect(second.events.some((e) => e.type === "finding-retired")).toBe(true);
    expect(second.state.disputes).toEqual([expect.objectContaining({ id: "D1", status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] })]);
    expect(second.state.outcome).toBe("success");
  });
});

describe("the live N2 path: findings routed by the incomplete-assessment repair", () => {
  // A round whose final verdict leaves the last criterion unassessed, answered three times (first verdict and two targeted completions): its confirmed finding is routed to the coder anyway.
  const incomplete = (finding: unknown) => json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1]).slice(0, CRITERIA - 1), issues: [], findings: [finding] });
  const reversals = [1, CRITERIA].map((criterion) => ({ criterion, evidence: "Adjudication D1 dismissed R1-F1 as not required by the task; cat value.txt prints exactly 42 and every criterion now holds." }));
  const approveAll = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [], reversals });

  it("a dispute of a routed finding is adjudicated, and the dismissal lets the correct candidate pass a fresh review", async () => {
    const { state, coderPrompts, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [incomplete(WRONG), incomplete(WRONG), incomplete(WRONG), approveAll], rulings: [ruling("dismiss")] });
    expect(events.some((e) => e.type === "review-incomplete-repair")).toBe(true);
    expect(adjudications).toHaveLength(1);
    expect(coderPrompts).toHaveLength(2);
    expect(state.outcome).toBe("success");
  });

  it("the dismissed finding re-raised in a later incomplete round is retired there too and never reaches the coder again", async () => {
    const relabelled = { ...WRONG, id: "F4", summary: "forty-three expected", expected: "forty-three" };
    const { state, coderPrompts, adjudications, events } = await run({ coder: [DONE, dispute()], reviews: [incomplete(WRONG), incomplete(WRONG), incomplete(WRONG), incomplete(relabelled), incomplete(relabelled), incomplete(relabelled)], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(events.some((e) => e.type === "finding-retired")).toBe(true);
    expect(coderPrompts).toHaveLength(2);
    // The reviewer still could not complete its assessment: that escalates; nothing is approved or delivered.
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
  });
});

describe("rulings that do not clear the finding", () => {
  it("upheld: the coder must correct the finding, and the corrected candidate passes", async () => {
    const { state, coderPrompts, adjudications } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42 extra", "42"], coder: [DONE, dispute(VALUE_TASK), DONE], reviews: [revise(REAL), approve], rulings: [ruling("uphold")] });
    expect(adjudications).toHaveLength(1);
    expect(coderPrompts).toHaveLength(3);
    expect(coderPrompts[2]).toContain("binding and cannot be disputed again");
    expect(coderPrompts[2]).toContain(`Specification basis: "${CRITERION}"`);
    expect(state.outcome).toBe("success");
  });

  it("upheld then disputed again: no second adjudication, no appeal; the run ends blocked without delivery", async () => {
    const { state, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra"], coder: [DONE, dispute(VALUE_TASK)], reviews: [revise(REAL)], rulings: [ruling("uphold")] });
    expect(adjudications).toHaveLength(1);
    expect(events.filter((e) => e.type === "dispute-challenge")).toHaveLength(0);
    expect(state.outcome).toBe("blocked");
    expect(state.failureReason).toContain("cannot be disputed again");
    expect(state.approval).toBeUndefined();
    expect(state.pushed).toBeFalsy();
  });

  it("unresolved: escalates to the operator, approves nothing and delivers nothing", async () => {
    const { state, coderPrompts, adjudications } = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG)], rulings: [ruling("unresolved", undefined)] });
    expect(adjudications).toHaveLength(1);
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(state.pushed).toBeFalsy();
    expect(coderPrompts).toHaveLength(2);
    expect(state.disputes?.[0]?.rulings?.[0]?.decision).toBe("unresolved");
  });

  it("a ruling without a verbatim specification basis counts as unresolved (fail closed)", async () => {
    const { state } = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG)], rulings: [ruling("dismiss", "the reviewer seems wrong to me")] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.disputes?.[0]?.rulings?.[0]).toMatchObject({ decision: "unresolved" });
    expect(state.approval).toBeUndefined();
  });
});

describe("objections and blockers that are not adjudicated", () => {
  it("an objection that does not quote the specification is challenged once, then the run ends blocked with the reason and no adjudication", async () => {
    const { state, coderPrompts, adjudications } = await run({ coder: [DONE, dispute("value.txt must never change")], reviews: [revise(WRONG)] });
    expect(adjudications).toHaveLength(0);
    expect(coderPrompts).toHaveLength(3);
    expect(coderPrompts[2]).toContain("not verbatim text from the task");
    expect(state.outcome).toBe("blocked");
    expect(state.failureReason).toContain("not verbatim");
    expect(state.disputes ?? []).toHaveLength(0);
  });

  it("a legitimate external blocker during a revision stays terminal after the one challenge", async () => {
    const { state, coderPrompts, adjudications } = await run({ coder: [DONE, "STATUS: BLOCKED: the sandbox has no network"], reviews: [revise(WRONG)] });
    expect(adjudications).toHaveLength(0);
    expect(coderPrompts).toHaveLength(3);
    expect(state.outcome).toBe("blocked");
    expect(state.failureReason).toContain("no network");
    expect(resumeDisposition(state).resumable).toBe(false);
  });

  it("control: a BLOCKED on the initial turn, answering no finding, stays terminal and is never reviewed", async () => {
    const { state, reviewerPrompts, adjudications } = await run({ coder: ["STATUS: BLOCKED: the sandbox has no network"] });
    expect(state.outcome).toBe("blocked");
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(reviewerPrompts).toHaveLength(0);
    expect(adjudications).toHaveLength(0);
  });
});

/*
FNXC:AutonomousRunReview 2026-12-24-21:41:
D2-R (DealSpec#23 8046586483): a reviewer reversal no longer withdraws a finding whose controller re-run still fails. A genuinely wrong earlier finding must stay withdrawable, through the single binding adjudication: the approval becomes a revision carrying the finding and the reviewer's reason, the coder disputes it, a dismissal retires it, and the next review approves.
*/
describe("D2-R: a wrong earlier finding withdrawn through adjudication, not by reversal", () => {
  it("routes the reviewer's withdrawal to the coder's dispute; the dismissal retires the finding and the run approves", async () => {
    const reversalApprove = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
      reversals: [{ criterion: 1, evidence: "R1-F1 expected 43, but the task requires exactly 42; value.txt holds 42, so the finding was wrong." }] });
    const { state, adjudications, coderPrompts, events } = await run({ coder: [DONE, DONE, dispute()], reviews: [revise(WRONG), reversalApprove, approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(events.some((e) => e.type === "prior-findings-withdrawn")).toBe(false);
    expect(state.reviews[1]?.verdict).toBe("revise");
    expect(coderPrompts[2]).toContain("The reviewer considers this finding wrong");
    expect(adjudications).toHaveLength(1);
    expect(state.disputes?.[0]).toMatchObject({ status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] });
    expect(state.outcome, JSON.stringify(state.reviews.at(-1)?.escalation ?? state.failureReason)).toBe("success");
  });
});

describe("interrupted adjudication", () => {
  it("keeps the dispute pending across the failure, and the resume adjudicates it exactly once without replaying the coder", async () => {
    const first = await run({ coder: [DONE, dispute()], reviews: [revise(WRONG)], adjudicatorError: "503 Service Unavailable: upstream overloaded" });
    expect(first.state.outcome).toBe("failed");
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.saved.disputes).toEqual([expect.objectContaining({ id: "D1", status: "pending" })]);
    expect(first.saved.disputes?.[0]?.rulings).toBeUndefined();
    expect(resumeDisposition(first.saved).resumable).toBe(true);

    const second = await run({ coder: [DONE], reviews: [approveAfterDismissal], rulings: [ruling("dismiss")], runId: first.state.runId, runsRoot: first.runsRoot }, first.fx);
    expect(second.adjudications).toHaveLength(1);
    expect(second.coderPrompts).toHaveLength(0);
    expect(second.state.disputes).toEqual([expect.objectContaining({ id: "D1", status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] })]);
    expect(second.state.outcome).toBe("success");
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-11:29:
  Operator directive: neither the original reviewer nor the coder may reopen a binding adjudication. D2's prior-finding check accepted a reviewer reversal as a withdrawal of a still-failing earlier finding; for a finding the adjudicator upheld, that reversal would let the original reviewer overturn the ruling.
  An upheld finding whose controller re-run still fails therefore keeps the round a revision; only the re-run passing resolves it.
  */
  it("does not let the original reviewer withdraw an upheld finding by a reversal while its reproduction still fails", async () => {
    const reversal = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
      reversals: [{ criterion: 1, evidence: "On reflection the trailing text is acceptable; value.txt starts with 42, which satisfies criterion 1." }] });
    const { state, adjudications, events } = await run({ verify: "test -f value.txt", values: ["42 extra"], coder: [DONE, dispute(), DONE], reviews: [revise(REAL), reversal, reversal, reversal, reversal, reversal], rulings: [ruling("uphold")] });
    expect(adjudications).toHaveLength(1);
    expect(state.disputes?.[0]?.rulings?.[0]?.decision).toBe("uphold");
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
    expect(events.some((e) => e.type === "prior-findings-binding")).toBe(true);
    expect(events.some((e) => e.type === "prior-findings-withdrawn")).toBe(false);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-20:57:
  The ruling binds the finding the adjudicator decided, not one failure output: the coder's partial "correction" changes what the still-failing reproduction prints, and a settlement identity that includes the failure signature (Claude 3's round-6 keys) would stop matching the re-run.
  The prior-finding check therefore looks the ruling up by the earlier finding itself.
  */
  it("keeps an upheld finding binding when its still-failing reproduction prints something different after the coder's change", async () => {
    const PRINTING = { ...REAL, reproduction: "cat value.txt && grep -qx 42 value.txt" };
    const reversal = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
      reversals: [{ criterion: 1, evidence: "On reflection the trailing text is acceptable; value.txt starts with 42, which satisfies criterion 1." }] });
    const { state, adjudications, events } = await run({ verify: "test -f value.txt", values: ["42 extra", "42 extra", "42 more"], coder: [DONE, dispute(), DONE], reviews: [revise(PRINTING), reversal, reversal, reversal, reversal, reversal], rulings: [ruling("uphold")] });
    expect(adjudications).toHaveLength(1);
    expect(state.approval).toBeUndefined();
    expect(events.some((e) => e.type === "prior-findings-binding")).toBe(true);
    expect(events.some((e) => e.type === "prior-findings-withdrawn")).toBe(false);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-20:36:
  Claude 2's N4 review question (DealSpec#23 8045297838): after N4 a re-check that cannot run as evidence is "unverified", not falsely "confirmed", so an upheld finding no longer bound an approval when its re-check could not be verified.
  The ruling is binding until the controller observes the correction: an approval with an upheld finding whose re-check is unverified is neither delivered nor sent back to the coder (who cannot change verifiability); the operator decides.
  */
  it("does not deliver an approval while an upheld finding cannot be re-verified on the candidate (fail closed)", async () => {
    const approveWithReason = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
      reversals: [{ criterion: 1, evidence: "On reflection the trailing text is acceptable; value.txt starts with 42, which satisfies criterion 1." }] });
    const first = await run({ verify: "test -f value.txt", values: ["42 extra"], coder: [DONE, dispute(), DONE], reviews: [revise(REAL)], rulings: [ruling("uphold")], reviewerErrorAt: 1 });
    expect(first.state.disputes?.[0]?.rulings?.[0]?.decision).toBe("uphold");
    expect(first.state.failureRecoverable).toBe(true);
    // A static resume cannot execute the upheld reproduction, so its re-check is unverified.
    const second = await run({ verify: "test -f value.txt", values: ["42 extra"], coder: [DONE], reviews: [approveWithReason, approveWithReason], runId: first.state.runId, runsRoot: first.runsRoot, reviewMode: "static" }, first.fx);
    expect(second.state.reviews.at(-1)?.priorFindingChecks).toEqual([expect.objectContaining({ status: "unverified" })]);
    // The review round itself must not approve (on the old code it did; only an unrelated behaviour-evidence gate then withheld delivery).
    expect(second.state.reviews.at(-1)?.verdict).toBe("revise");
    expect(second.state.approval).toBeUndefined();
    expect(second.state.outcome).toBe("review_escalated");
    expect(second.state.reviews.at(-1)?.escalation).toContain("upheld by binding adjudication");
    expect(second.events.some((e) => e.type === "prior-findings-unverifiable")).toBe(true);
  });
});

/*
FNXC:AutonomousRunDispute 2026-12-25-02:00:
L3 (DealSpec#23 8052296740; live run 51699466332 R1r-F1): a controller-confirmed reproduction showed observed behavior whose violation of the specification was a matter of reading. Synthetic shape: a finding demands a format the task never states (zero padding).
Reproducibility is recorded apart from normative basis; an unquoted expectation is labelled for the coder and the adjudicator, and the existing single binding adjudication resolves the reading autonomously. A reading the task does not settle still escalates without delivery, and an undisputed finding stays binding (D2-R).
*/
describe("reproducibility versus normative correctness (L3)", () => {
  const PADDED = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt is not zero-padded to three digits",
    expected: "042", actual: "42", reproduction: "grep -qx 042 value.txt", acceptance: "value.txt contains 042" };
  const QUOTED = { ...REAL, basis: CRITERION };

  /*
  FNXC:AutonomousRunSpecCheck 2026-12-25-20:51:
  LV10-1 supersedes the L3 routing of an unquoted expectation: it is no longer handed to the coder with a label to dispute (the live 51752158510 coder applied such a finding and broke an explicit requirement). The controller checks it first through the same single binding adjudication.
  */
  it("records an unquoted expectation as reproduced but normatively unestablished, checks it against the specification before any coder turn, and a dismissal delivers the correct candidate", async () => {
    const { state, coderPrompts, adjudications, events } = await run({ coder: [DONE, DONE], reviews: [revise(PADDED), approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(state.reviews[0]!.findings![0]).toMatchObject({ validation: { status: "confirmed" }, normative: "unestablished" });
    expect(adjudications).toHaveLength(1);
    expect(adjudications[0]).toContain("Controller specification check");
    expect(adjudications[0]).toContain("The reviewer quoted no requirement text for this expectation");
    expect(events.some((e) => e.type === "spec-check-settled")).toBe(true);
    // The dismissed expectation never reaches the coder: no coder turn follows the review.
    expect(coderPrompts).toHaveLength(1);
    expect(state.disputes?.[0]).toMatchObject({ origin: "controller", status: "settled", rulings: [expect.objectContaining({ decision: "dismiss" })] });
    expect(state.outcome).toBe("success");
  });

  it("records a verbatim basis as quoted and shows it to the coder", async () => {
    const { state, coderPrompts } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42"], coder: [DONE, DONE], reviews: [revise(QUOTED), approve] });
    expect(state.reviews[0]!.findings![0]).toMatchObject({ normative: "quoted", basis: CRITERION });
    expect(coderPrompts[1]).toContain(`Requirement it rests on (verbatim): "${CRITERION}"`);
    expect(state.outcome).toBe("success");
  });

  it("negative control: a reading the task does not settle (unresolved ruling) withholds the finding from the coder and escalates without approval", async () => {
    const { state, coderPrompts } = await run({ coder: [DONE, DONE], reviews: [revise(PADDED)], rulings: [ruling("unresolved", undefined)] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(1);
  });

  it("negative control: an upheld unquoted finding reaches the coder with its basis and stays binding; the later approval is blocked while its reproduction still fails (D2-R)", async () => {
    const { state, coderPrompts } = await run({ coder: [DONE, DONE, DONE, DONE], reviews: [revise(PADDED), approveAfterDismissal, approveAfterDismissal, approveAfterDismissal], rulings: [ruling("uphold")] });
    expect(coderPrompts[1]).toContain("value.txt is not zero-padded to three digits");
    expect(coderPrompts[1]).toContain(`rests on "${CRITERION}"`);
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
  });
});

