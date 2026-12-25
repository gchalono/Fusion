/**
 * FNXC:AutonomousRunReviewFindings 2026-12-21-09:14:
 * Real pipeline runs with scripted planner, coder and reviewer sessions (no model, no network): the controller must validate reproducible findings itself before forwarding them, give the reviewer one re-check for refuted or incomplete findings, and end with review_escalated instead of approving or looping when a rejection has no substantiated grounds.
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
import { upholdSpecCheck } from "./fixtures/spec-check.js";

/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
Scripted verdicts assess every plan criterion: the operator check the controller fixes at the front, the planner's one obligation, then the standard criteria (pipeline.ts since 0f42b1b0).
The former 1 + standard count left the last criterion unassessed, so every scripted approval was malformed and escalated (baseline failures in hosted runs 51417769358 and 51444374564).
*/
const CRITERIA = 2 + STANDARD_CRITERIA.length;

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const PLAN = json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: null, installCommand: null, differential: null });
const allMet = (unmet: number[] = []) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const finding = (over: Record<string, unknown> = {}) => ({
  id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt does not contain 42",
  expected: "42", actual: "something else", reproduction: "grep -qx 42 value.txt", acceptance: "value.txt contains exactly 42", ...over,
});
const verdict = (v: "approve" | "revise", findings: unknown[] | undefined, unmet: number[] = v === "revise" ? [1] : [], issues: string[] = []) =>
  json({ verdict: v, summary: v === "approve" ? "Correct." : "Wrong value.", criteria: allMet(unmet), issues, ...(findings ? { findings } : {}) });
/*
FNXC:AutonomousRunReview 2026-12-23-23:26:
An approval that flips criteria the same round, or an earlier round on the identical diff, judged unmet must justify each flip (ReversalGuard, 78e19ad8/ecfeb5a8); the re-check prompt asks for exactly this field.
These scripts predate the guard, so their withdrawing approvals carried no reversal and were refused as malformed (hosted run 51459485906); the scripted reviewer now states the evidence a compliant reviewer gives.
*/
const REVERSAL = "Re-ran `grep -qx 42 value.txt` on the reviewed tree: exit 0, so value.txt holds exactly 42.";
const justifiedApprove = (reversed: number[] = [1]) =>
  json({ verdict: "approve", summary: "Correct.", criteria: allMet(), issues: [], findings: [], reversals: reversed.map((criterion) => ({ criterion, evidence: REVERSAL })) });
/** The full plan matrix for a scripted plan with `planCriteria` criteria: operator checks, the planner's matching obligations, then the standard criteria. */
const planMatrix = (planCriteria: number, unmet: number[]) => Array.from({ length: 2 * planCriteria + STANDARD_CRITERIA.length }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));

/** Coder writes `values[i]` on its i-th turn; the reviewer answers with `reviews[j]` on its j-th prompt (re-checks included). */
async function run(script: { values: string[]; reviews: string[]; reviewMode?: "probe" | "static"; plan?: string; coderText?: string }) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const workspaceDuringCoding: string[] = [];
  const events: string[] = [];
  // The operator's behavioral criteria are the scripted plan's criteria, so criterion ids in reviews and conflict claims keep their meaning.
  const criteria = JSON.parse((script.plan ?? PLAN).replace(/^```json\n|\n```$/g, "")).acceptanceCriteria as string[];
  const fx = valueFixture({ criteria });
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-findings-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    ...(script.reviewMode ? { reviewMode: script.reviewMode } : {}),
    agentFactory: async (options) => {
      const agent = {
        role: options.role,
        prompt: async (text: string) => {
          const specCheck = upholdSpecCheck(text);
          if (specCheck) return { text: specCheck, stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "planner") return { text: script.plan ?? PLAN, stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "coder") {
            const turn = coderPrompts.push(text) - 1;
            workspaceDuringCoding.push(readFileSync(join(options.cwd, "value.txt"), "utf8"));
            writeFileSync(join(options.cwd, "value.txt"), `${script.values[Math.min(turn, script.values.length - 1)]}\n`);
            return { text: script.coderText ?? "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          const turn = reviewerPrompts.push(text) - 1;
          return { text: script.reviews[turn] ?? verdict("approve", []), stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
      return agent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, workspaceDuringCoding, events };
}

/*
FNXC:AutonomousRunReview 2026-12-23-23:26:
Conflict ids index the full numbered plan matrix the coder sees (operator checks, then the planner's obligations, then standard criteria), so a claim names every criterion its alternatives violate, including the obligation that restates a conflicting operator check.
The former claim named only operator ids 1 and 2 from the pre-0f42b1b0 layout, which left the restating obligation unexplained.
*/
const conflictClaim = (planCriteria: number) => {
  const pair = (id: number) => [id, id + planCriteria];
  return json({ conflict: { conflictingCriteria: [...pair(1), ...pair(2)], description: "42 and 1 cannot both hold", evidence: ["cat value.txt"], alternatives: [{ id: "A", description: "write 42", satisfies: pair(1), violates: pair(2) }, { id: "B", description: "keep 1", satisfies: pair(2), violates: pair(1) }], recommendation: { alternative: "A", rationale: "task asks for 42" }, implemented: "A" } }) + "\nSTATUS: CONFLICT: 42 vs 1";
};

describe("evidence-backed reviewer findings", () => {
  it("keeps a complete initial assessment without an unnecessary completion turn", async () => {
    const { state, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("approve", [])], reviewMode: "static" });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(1);
    expect(reviewerPrompts[0]).not.toContain("Complete these missing or unsupported assessments");
  });

  /*
  FNXC:AutonomousRunReview 2026-12-23-22:59:
  Review-and-repair loop contract (DealSpec#23 review remediation): a complete review needs no completion turn; an incomplete review gets targeted recovery that keeps the valid assessments; a review that stays incomplete escalates without inventing a coder repair; genuine defects still reach the coder.
  */
  it("recovers an approval that omits a criterion with one targeted completion turn and keeps the assessed criteria", async () => {
    const omitted = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 1), issues: [], findings: [] });
    const { state, coderPrompts, reviewerPrompts, events } = await run({ values: ["42"], reviews: [omitted, verdict("approve", [])], reviewMode: "static" });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("Complete these missing or unsupported assessments");
    expect(reviewerPrompts[1]).toContain(`${CRITERIA}. `);
    // Every assessment the first answer gave is recorded by the controller and not re-requested.
    expect(reviewerPrompts[1]).toContain(`recorded your other assessments (${Array.from({ length: CRITERIA - 1 }, (_, i) => `${i + 1}. met`).join(", ")})`);
    expect(events.filter((e) => e.startsWith("review-assessment-incomplete:"))).toHaveLength(1);
    expect(state.reviews.map((r) => r.verdict)).toEqual(["approve"]);
  });

  it("escalates a review that stays incomplete after two targeted completion turns, without a coder repair", async () => {
    const omitted = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 1), issues: [], findings: [] });
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [omitted, omitted, omitted], reviewMode: "static" });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(3);
    expect(state.reviews[0]!.escalation).toContain(`criterion-specific assessment for ${CRITERIA} after two targeted completion turns`);
  });

  // FNXC:AutonomousRunReviewConvergence 2026-12-25-21:11: LV10-2 — an unchanged completion answer is named in the second request, so that turn is not a verbatim repeat; the bound (two turns) and the escalation are unchanged.
  it("names an unchanged completion answer in the second request instead of repeating the first", async () => {
    const omitted = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 1), issues: [], findings: [] });
    const { state, reviewerPrompts, events } = await run({ values: ["42"], reviews: [omitted, omitted, omitted], reviewMode: "static" });
    expect(state.outcome).toBe("review_escalated");
    expect(reviewerPrompts).toHaveLength(3);
    expect(reviewerPrompts[1]).not.toContain("your previous answer left this unchanged");
    expect(reviewerPrompts[2]).toContain(`${CRITERIA}. `);
    expect(reviewerPrompts[2]).toContain("your previous answer left this unchanged with the same evidence; repeating it cannot settle the criterion");
    expect(events.filter((e) => e.startsWith("review-completion-no-progress:"))).toEqual([`review-completion-no-progress:criteria ${CRITERIA} came back with the same evidence and the same gap; the next request says so`]);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-01:40:
  Scripted replay of live run 51481197233 (DealSpec#23 comment 8016220330): the reviewer reported a correct, reproducible defect while one unrelated criterion stayed without a usable assessment through both completion turns, and the run escalated with the defect unrepaired.
  Incomplete assessment blocks approval but not correction of an independently validated defect: the controller-confirmed finding reaches the coder, the unresolved criterion is kept unmet with the controller's reason, and approval comes only from a fresh review of the repaired candidate.
  */
  const incompleteWithFinding = (findings: unknown[]) => json({ verdict: "revise", summary: "Wrong value.", criteria: allMet([1]).slice(0, CRITERIA - 1), issues: [], findings });

  it("routes a controller-confirmed finding to the coder although an unrelated criterion stays unassessed, then approves only after a fresh review", async () => {
    const incomplete = incompleteWithFinding([finding()]);
    const { state, coderPrompts, reviewerPrompts, events } = await run({ values: ["40", "42"], reviews: [incomplete, incomplete, incomplete, verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(4);
    expect(reviewerPrompts[1]).toContain("Complete these missing or unsupported assessments");
    expect(coderPrompts).toHaveLength(2);
    // The repair names the defect once (completion restatements are the same finding) with the controller's own observation.
    expect(coderPrompts[1]).toContain("[R1-F1 major, criteria 1] value.txt:1 value.txt does not contain 42");
    expect(coderPrompts[1]).toContain("confirmed by the controller, exit 1");
    expect(coderPrompts[1].match(/value\.txt does not contain 42/g)).toHaveLength(1);
    // Completion findings are round-numbered (acceptance O1): the restated finding of completion turn 1 in round 1 would be R1c1-F1, never a round-less id.
    expect(JSON.stringify(state.reviews)).not.toMatch(/Rcompletion-/);
    const first = state.reviews[0]!;
    expect(first.verdict).toBe("revise");
    expect(first.escalation).toBeUndefined();
    expect(first.incompleteAssessment).toEqual({ gaps: [{ criterion: CRITERIA, reason: "the criterion was not assessed" }], noFinalVerdict: false, routedFindings: ["R1-F1"] });
    expect(first.criteria!.find((c) => c.id === CRITERIA)?.met).toBe(false);
    expect(events.filter((e) => e.startsWith("review-incomplete-repair:"))).toHaveLength(1);
    expect(events.some((e) => e.startsWith("review-assessment-escalated:") && e.includes(`${CRITERIA}: the criterion was not assessed`))).toBe(true);
    // Fresh verification and review of the repaired candidate precede the approval, which is bound to that candidate.
    expect(state.reviews.map((r) => r.verdict)).toEqual(["revise", "approve"]);
    expect(state.reviews[1]!.diffSha256).not.toBe(first.diffSha256);
    expect(state.approval?.round).toBe(2);
    expect(state.approval?.diffSha256).toBe(state.reviews[1]!.diffSha256);
  });

  it("never repairs from an unvalidated finding of an incomplete round: refuted, unverified and judgment findings escalate", async () => {
    const judgment = finding({ kind: "judgment", reproduction: undefined, evidence: "The value is hard-coded twice." });
    const cases: Array<{ values: string[]; findings: unknown[]; reviewMode?: "static" }> = [
      { values: ["42"], findings: [finding()] }, // the reproduction exits 0: refuted
      { values: ["40"], findings: [finding()], reviewMode: "static" }, // static review never executes it: unverified
      { values: ["40"], findings: [judgment] },
      { values: ["40"], findings: [finding({ reproduction: "exit 1" })] }, // meaningless probe
    ];
    for (const c of cases) {
      const incomplete = incompleteWithFinding(c.findings);
      const { state, coderPrompts, events } = await run({ values: c.values, reviews: [incomplete, incomplete, incomplete], ...(c.reviewMode ? { reviewMode: c.reviewMode } : {}) });
      expect(state.outcome).toBe("review_escalated");
      expect(state.approval).toBeUndefined();
      expect(coderPrompts).toHaveLength(1);
      expect(state.reviews[0]!.incompleteAssessment?.routedFindings).toEqual([]);
      expect(state.reviews[0]!.findings![0]!.validation?.status).not.toBe("confirmed");
      expect(events.some((e) => e.startsWith("review-incomplete-repair:"))).toBe(false);
    }
  });

  it("bounds repair cycles when every review stays incomplete and the defect is never fixed", async () => {
    const incomplete = incompleteWithFinding([finding()]);
    const { state, coderPrompts } = await run({ values: ["40", "41", "43", "44", "45"], reviews: Array.from({ length: 30 }, () => incomplete) });
    expect(state.approval).toBeUndefined();
    expect(["unapproved", "stalled", "review_escalated"]).toContain(state.outcome);
    expect(state.reviews.length).toBeLessThanOrEqual(3);
    expect(coderPrompts.length).toBeLessThanOrEqual(state.reviews.length + 1);
    // Every round kept the unresolved criterion explicitly unmet.
    for (const r of state.reviews) expect(r.criteria!.find((c) => c.id === CRITERIA)?.met).toBe(false);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-02:20:
  Successor audit (DealSpec#23): a malformed verdict escalates after one restate and discards its findings, so a controller-reproducible defect reported beside one invalid finding, or inside a self-contradicting approval, never reached the coder (the live-run failure class of 51481197233 on another path).
  A malformed answer still never approves; only findings the controller itself confirms are routed, and the round is reviewed afresh after the repair.
  */
  it("routes a controller-confirmed finding that arrived beside an invalid finding in an approval that stayed malformed", async () => {
    // On a revision an invalid finding is not malformed (it goes to the findings re-check); on an approval it is.
    const invalid = { id: "F2", severity: "major", kind: "reproducible", criteria: [1], summary: "something else is wrong" };
    const malformed = verdict("approve", [finding(), invalid]);
    const { state, coderPrompts, reviewerPrompts, events } = await run({ values: ["40", "42"], reviews: [malformed, malformed, verdict("approve", [])] });
    expect(events.filter((e) => e.startsWith("review-malformed:"))).toHaveLength(2);
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(3);
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value.txt does not contain 42");
    expect(coderPrompts[1]).toContain("confirmed by the controller, exit 1");
    expect(coderPrompts[1]).not.toContain("something else is wrong");
    expect(state.reviews[0]!.escalation).toBeUndefined();
    expect(state.reviews[0]!.malformedRepair?.routedFindings).toHaveLength(1);
    expect(state.reviews.map((r) => r.verdict)).toEqual(["revise", "approve"]);
  });

  it("routes a confirmed blocking finding from an approval that kept contradicting itself, and never approves that round", async () => {
    const contradiction = verdict("approve", [finding()]);
    const { state, coderPrompts } = await run({ values: ["40", "42"], reviews: [contradiction, contradiction, verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("confirmed by the controller, exit 1");
    expect(state.reviews[0]!.verdict).toBe("revise");
    expect(state.approval?.round).toBe(2);
  });

  it("still escalates a malformed verdict whose findings the controller does not confirm, and an answer without JSON", async () => {
    const contradiction = verdict("approve", [finding()]);
    const refuted = await run({ values: ["42"], reviews: [contradiction, contradiction] });
    expect(refuted.state.outcome).toBe("review_escalated");
    expect(refuted.coderPrompts).toHaveLength(1);
    const noJson = await run({ values: ["40"], reviews: ["I cannot review this."] });
    expect(noJson.state.outcome).toBe("review_escalated");
    expect(noJson.reviewerPrompts).toHaveLength(1);
    expect(noJson.coderPrompts).toHaveLength(1);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-02:35:
  Successor audit D2: an approval in a later round was accepted while the reproduction of an earlier controller-confirmed defect still failed on the repaired candidate (no operator oracle in spec-only runs would catch it).
  The controller re-runs earlier confirmed reproductions on every later candidate; an approval they contradict gets one re-check turn and stands only if the reviewer explicitly withdraws the finding with a justified reversal.
  */
  it("does not approve a repaired candidate while an earlier controller-confirmed reproduction still fails", async () => {
    const { state, reviewerPrompts, events } = await run({ values: ["40", "41"], reviews: [verdict("revise", [finding()]), verdict("approve", []), verdict("revise", [finding()])] });
    expect(state.approval).toBeUndefined();
    expect(state.outcome).not.toBe("success");
    expect(reviewerPrompts.length).toBeGreaterThanOrEqual(3);
    expect(reviewerPrompts[1]).toContain("R1-F1");
    expect(reviewerPrompts[1]).toMatch(/still fails/);
    expect(reviewerPrompts[2]).toMatch(/contradicts|still fails/);
    expect(state.reviews[1]!.verdict).toBe("revise");
    expect(state.reviews[1]!.priorFindingChecks).toEqual([{ id: "R1-F1", round: 1, status: "still_failing" }]);
    expect(events.some((e) => e.startsWith("prior-findings-recheck:"))).toBe(true);
  });

  it("approves without an extra turn when every earlier confirmed reproduction now passes", async () => {
    const { state, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding()]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toMatch(/now passes/);
    expect(state.reviews[1]!.priorFindingChecks).toEqual([{ id: "R1-F1", round: 1, status: "resolved" }]);
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-21:41:
  Acceptance defect D2-R (DealSpec#23 8046586483) replaces the former "withdraws a wrong earlier finding with a justified reversal" case: a reversal no longer withdraws a finding whose controller re-run still fails, whether it arrives in the approval itself or after a re-check turn.
  The approval becomes a revision without a re-check turn; the finding is carried on the round with the reviewer's stated reason so the coder can dispute it (blocked-dispute.test.ts covers the dismissal path that keeps a wrong finding withdrawable).
  */
  it("does not accept a reviewer reversal of an earlier finding whose controller re-run still fails (D2-R)", async () => {
    // FNXC:AutonomousRunSpecCheck 2026-12-25-20:56: the wrong finding quotes (and misreads) the criterion, so it reaches the coder undisputed as before; an unquoted one is checked against the specification first (spec-check.test.ts).
    const wrong = finding({ summary: "value.txt does not contain 43", expected: "43", reproduction: "grep -qx 43 value.txt", acceptance: "value.txt contains exactly 43", basis: "value.txt contains exactly 42" });
    const { state, reviewerPrompts, coderPrompts, events } = await run({ values: ["40", "42"], reviews: [verdict("revise", [wrong]), justifiedApprove()] });
    expect(state.reviews[1]!.verdict).toBe("revise");
    expect(state.reviews[1]!.priorFindingChecks).toEqual([{ id: "R1-F1", round: 1, status: "still_failing" }]);
    expect(state.reviews[1]!.findings?.map((f) => f.id)).toContain("R1-F1");
    expect(state.approval).toBeUndefined();
    expect(events.some((e) => e.startsWith("prior-findings-withdrawn:"))).toBe(false);
    expect(events.some((e) => e.startsWith("prior-findings-contradicted:"))).toBe(true);
    // No re-check turn: round 2 used exactly one reviewer prompt.
    expect(reviewerPrompts[2]).not.toMatch(/^Your approval contradicts controller evidence/);
    expect(coderPrompts[2]).toContain("The reviewer considers this finding wrong");
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-03:00:
  Successor audit D3, the live mechanism of run 51481197233: the second completion turn closed the last gap, so every criterion was assessed, but the two-turn loop ended before the reviewer was asked for its final verdict ("no complete final reviewer verdict was obtained").
  One more turn is spent only in exactly that state, asking for the final verdict against the now complete matrix; it can approve only as a complete, evidence-backed verdict that preserves every recorded assessment.
  */
  it("numbers completion-turn findings by round so ids stay unique across rounds (acceptance O1)", async () => {
    const omitted = (findings: unknown[]) => json({ verdict: "revise", summary: "Wrong value.", criteria: allMet([1]).slice(0, CRITERIA - 1), issues: [], findings });
    const other = finding({ id: "F9", summary: "value.txt has a trailing space", reproduction: "! grep -q ' $' value.txt", acceptance: "no trailing space" });
    const { state } = await run({ values: ["40 ", "42"], reviews: [omitted([finding()]), omitted([finding(), other]), omitted([finding(), other]), verdict("approve", [])] });
    const ids = state.reviews[0]!.findings!.map((f) => f.id);
    expect(ids).toContain("R1-F1");
    // Ids are numbered by position within each answer; the new finding of completion turn 1 is labelled with round 1.
    expect(state.reviews[0]!.findings!.find((f) => f.summary === "value.txt has a trailing space")?.id).toMatch(/^R1c1-F\d+$/);
  });

  /*
  FNXC:AutonomousRunReviewConvergence 2026-12-25-03:34:
  Live run 51713246416 (successor-8): completion answers assessed exactly the requested criteria, the controller held the whole matrix and the reviewer's explicit verdict, yet the D3 loop demanded a restated "complete final verdict" and escalated.
  The controller now assembles the verdict from the recorded matrix once every criterion is assessed: no final-verdict turn, at most two completion turns, and approval still needs the reviewer's explicit approve, every criterion met and no blocking finding.
  */
  it("assembles the final verdict from the recorded matrix when the second completion closed the last gap, without a further turn", async () => {
    const omitTwo = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 2), issues: [], findings: [] });
    const lastOnly = (id: number, kind = "approve") => json({ verdict: kind, summary: "Completed.", criteria: [{ id, met: true, evidence: "checked" }], findings: [] });
    const { state, reviewerPrompts, coderPrompts, events } = await run({ values: ["42"], reviews: [omitTwo, lastOnly(CRITERIA - 1), lastOnly(CRITERIA), verdict("revise", [])], reviewMode: "static" });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(3);
    expect(coderPrompts).toHaveLength(1);
    expect(events.some((e) => e.startsWith("review-verdict-assembled:"))).toBe(true);
    expect(state.reviews[0]!.incompleteAssessment).toBeUndefined();
  });

  it("does not approve an assembled matrix when the reviewer's explicit verdict is revise, and never spends more than two completion turns", async () => {
    const omitTwo = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 2), issues: [], findings: [] });
    const lastOnly = (id: number, kind: string) => json({ verdict: kind, summary: "Completed.", criteria: [{ id, met: true, evidence: "checked" }], findings: [] });
    const { state, reviewerPrompts, events } = await run({ values: ["42"], reviews: [omitTwo, lastOnly(CRITERIA - 1, "revise"), lastOnly(CRITERIA, "revise"), verdict("approve", [])], reviewMode: "static" });
    // The reviewer's last explicit word is revise, so the complete all-met matrix is assembled as "revise"; the existing re-check of a rejection without findings then asks the reviewer, and only its explicit approval approves.
    expect(events.find((e) => e.startsWith("review-verdict-assembled:"))).toContain('final verdict "revise"');
    expect(reviewerPrompts[3]).toMatch(/^The controller checked your findings independently/);
    expect(state.reviews[0]!.incompleteAssessment).toBeUndefined();
    expect(reviewerPrompts.slice(0, 3).filter((p) => p.includes("Complete these missing or unsupported assessments"))).toHaveLength(2);
    expect(reviewerPrompts.filter((p) => p.includes("state your final verdict against the complete matrix"))).toHaveLength(0);
  });

  it("does not accept a completion answer that reverses an assessment it was told to preserve", async () => {
    const omitted = json({ verdict: "approve", summary: "Correct.", criteria: allMet().slice(0, CRITERIA - 1), issues: [], findings: [] });
    const reversed = json({ verdict: "revise", summary: "Changed my mind.", criteria: allMet([1]), issues: [], findings: [] });
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [omitted, reversed, verdict("approve", [])], reviewMode: "static" });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(3);
    expect(state.reviews[0]!.criteria!.find((c) => c.id === 1)?.met).toBe(true);
  });

  it("forwards a finding the controller reproduced, with its observed result, then accepts the fix", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding()]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(2);
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("[R1-F1 major, criteria 1] value.txt:1 value.txt does not contain 42");
    expect(coderPrompts[1]).toContain("confirmed by the controller, exit 1");
    expect(coderPrompts[1]).toContain("Done when: value.txt contains exactly 42");
    expect(state.reviews[0]!.findings![0]).toMatchObject({ id: "R1-F1", validation: { status: "confirmed", exitCode: 1 } });
    expect(state.reviews[0]!.falsePositives ?? []).toEqual([]);
  });

  it("does not act on a finding that does not reproduce: one re-check, the reviewer withdraws it, the false positive is recorded", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [finding()]), justifiedApprove()] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("`grep -qx 42 value.txt` EXITED 0");
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]!.verdict).toBe("approve");
    expect(state.reviews[0]!.recheck).toBe(true);
    expect(state.reviews[0]!.falsePositives!.map((f) => f.id)).toEqual(["R1-F1"]);
    expect(renderReport(state)).toMatch(/false positive/i);
  });

  it("ends review_escalated, not approved and not resumable, when the reviewer insists on refuted findings", async () => {
    const { state, coderPrompts, events } = await run({ values: ["42"], reviews: [verdict("revise", [finding()]), verdict("revise", [finding()])] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(1);
    expect(state.pushed).toBeFalsy();
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(events.some((e) => e.startsWith("review-escalated:"))).toBe(true);
    expect(renderReport(state)).toContain("review_escalated");
  });

  it("escalates a judgment finding the operator must decide instead of sending it to the coder", async () => {
    const judgment = finding({ kind: "judgment", reproduction: undefined, evidence: "Storing the value in plain text conflicts with the deployment policy.", escalate: true });
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [judgment])] });
    expect(state.outcome).toBe("review_escalated");
    expect(reviewerPrompts).toHaveLength(1);
    expect(coderPrompts).toHaveLength(1);
    expect(state.reviews[0]!.findings![0]).toMatchObject({ kind: "judgment", escalate: true, validation: { status: "not_required" } });
  });

  it("forwards a non-escalated judgment finding to the coder without executing anything", async () => {
    const judgment = finding({ kind: "judgment", reproduction: undefined, evidence: "The value is hard-coded twice." });
    const { state, coderPrompts } = await run({ values: ["42", "42"], reviews: [verdict("revise", [judgment]), justifiedApprove()] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts[1]).toContain("Reviewer judgment (not executable): The value is hard-coded twice.");
  });

  // R10: an approval that reports a blocking finding contradicts itself; the reviewer restates it once (here as a revision) before anything reaches the coder.
  it("never approves with a blocking finding: the contradiction is restated, then the confirmed finding drives a revision; the reviewer's command never touches the workspace", async () => {
    // A genuine (non-trivial) failing probe that also overwrites the file in its copy.
    const tamper = finding({ reproduction: "echo 0 > value.txt; grep -qx 0 value.txt && exit 1" });
    const { state, coderPrompts, reviewerPrompts, workspaceDuringCoding } = await run({ values: ["42", "42"], reviews: [verdict("approve", [tamper]), verdict("revise", [tamper]), justifiedApprove()] });
    expect(reviewerPrompts[1]).toContain("reports 1 blocking finding(s)");
    expect(state.reviews[0]!.verdict).toBe("revise");
    // FNXC:AutonomousRunReview 2026-12-24-21:41: D2-R. The reproduction fails on every candidate, so the controller's re-run still confirms it after the repair; the reviewer's later reversal no longer withdraws it (only a binding dismissal could), so the run never approves.
    expect(state.reviews[1]!.verdict).toBe("revise");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts.length).toBeGreaterThanOrEqual(2);
    expect(workspaceDuringCoding[1]).toBe("42\n");
  });

  it("keeps an unmet criterion that no finding explains as grounds after the re-check (fail closed)", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", []), verdict("revise", []), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts[1]).toContain("Criteria 1 are judged unmet but no finding explains why");
    expect(coderPrompts[1]).toContain("Acceptance criterion 1 judged unmet without a structured finding");
  });

  /*
  FNXC:AutonomousRunReviewFindings 2026-12-25-01:36:
  Operator ruling after live run 51699466332 (DealSpec#23 8052227106, 8052296740 L1): an unresolved operator judgment blocks approval but never preempts correction of a controller-confirmed defect.
  The former assertion here (escalate in round 1, one coder turn) encoded exactly the preemption the ruling removes; the judgment is now held pending, the confirmed defect is repaired, and the judgment escalates once no confirmed ground remains.
  */
  it("holds an operator judgment pending while a confirmed defect is repaired, then escalates it instead of approving", async () => {
    const judgment = finding({ id: "POLICY", kind: "judgment", reproduction: undefined, summary: "POLICY-CONCERN", evidence: "Conflicts with the deployment policy.", escalate: true });
    const { state, coderPrompts, events } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding(), judgment]), justifiedApprove()] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value.txt does not contain 42");
    expect(state.reviews[0]!.escalation).toBeUndefined();
    expect(state.reviews[0]!.pendingJudgments?.map((j) => j.id)).toEqual(["R1-F2"]);
    expect(state.reviews[1]!.escalation).toContain("R1-F2");
    expect(events.some((e) => e.startsWith("judgment-pending-fixes:"))).toBe(true);
    expect(renderReport(state)).toContain("POLICY-CONCERN");
  });

  it("escalates a judgment finding beside a confirmed conflict claim that does not explain every unmet criterion, instead of looping", async () => {
    const plan = json({ title: "Fast and compatible", summary: "s", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42", "value.txt stays 1", "value.txt ends with a newline"], verifyCommand: null, installCommand: null, differential: null });
    const claim = conflictClaim(3);
    const judgment = finding({ id: "POLICY", kind: "judgment", reproduction: undefined, criteria: [3], summary: "POLICY-CONCERN", evidence: "Policy question.", escalate: true });
    const review = json({ verdict: "revise", summary: "Conflict is real; policy question remains.", criteria: planMatrix(3, [2, 3, 5, 6]), issues: [], findings: [judgment], conflictGenuine: true, conflictAssessment: "Genuine." });
    const { state, coderPrompts } = await run({ values: ["42"], reviews: [review, review, review], plan, coderText: claim });
    expect(state.outcome).toBe("review_escalated");
    expect(coderPrompts).toHaveLength(1);
    expect(state.reviews.at(-1)!.escalation).toMatch(/R1r?-F1/);
  });

  it("lets a confirmed conflict that explains every unmet criterion pause for the trade-off decision even with a judgment escalation", async () => {
    const plan = json({ title: "Fast and compatible", summary: "s", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42", "value.txt stays 1"], verifyCommand: null, installCommand: null, differential: null });
    const claim = conflictClaim(2);
    const judgment = finding({ id: "POLICY", kind: "judgment", reproduction: undefined, criteria: [2], summary: "POLICY-CONCERN", evidence: "Which value wins is a product decision.", escalate: true });
    const review = json({ verdict: "revise", summary: "Conflict is real.", criteria: planMatrix(2, [2, 4]), issues: [], findings: [judgment], conflictGenuine: true, conflictAssessment: "Genuine." });
    const { state, coderPrompts } = await run({ values: ["42"], reviews: [review, review], plan, coderText: claim });
    expect(state.outcome).toBe("tradeoff_required");
    expect(coderPrompts).toHaveLength(1);
  });

  it("re-checks a rejection whose defects are only free text, and escalates them rather than dropping them", async () => {
    const freeText = json({ verdict: "revise", summary: "Wrong value.", criteria: allMet(), issues: ["value is 40, a real bug"], findings: [] });
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [freeText, freeText] });
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("value is 40, a real bug");
    expect(state.outcome).toBe("review_escalated");
    expect(coderPrompts).toHaveLength(1);
    expect(state.reviews[0]!.escalation).toContain("value is 40, a real bug");
    expect(renderReport(state)).toContain("value is 40, a real bug");
  });

  it("numbers re-check findings separately so ids stay unique within a round", async () => {
    const fixed = finding({ reproduction: "grep -qx 41 value.txt", summary: "corrected" });
    const { state } = await run({ values: ["42", "42"], reviews: [verdict("revise", [finding()]), verdict("revise", [fixed]), verdict("approve", [])] });
    const ids = [...state.reviews[0]!.findings!, ...state.reviews[0]!.falsePositives!].map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(state.reviews[0]!.findings!.map((f) => f.id)).toEqual(["R1r-F1"]);
  });

  it("does not count a command that cannot run (exit 127) as a confirmed defect", async () => {
    const broken = finding({ reproduction: "no-such-tool-xyz --check value.txt" });
    const { state, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [broken]), justifiedApprove()] });
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("could not run");
    expect(state.outcome).toBe("success");
  });

  it("never executes reviewer commands under --static-review (the reviewer there has no shell)", async () => {
    const tamper = finding({ reproduction: "touch /tmp/fusion-static-review-must-not-run-$$; exit 1" });
    const { state, coderPrompts } = await run({ reviewMode: "static", values: ["40", "42"], reviews: [verdict("revise", [tamper]), verdict("approve", [])] });
    expect(state.reviews[0]!.findings![0]!.validation).toMatchObject({ status: "unverified" });
    expect(state.reviews[0]!.findings![0]!.validation!.exitCode).toBeUndefined();
    expect(coderPrompts).toHaveLength(2);
  });

  it("keeps minor findings advisory: they never block an approval", async () => {
    const { state, coderPrompts } = await run({ values: ["42"], reviews: [verdict("approve", [finding({ severity: "minor", reproduction: "exit 1" })])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
  });

  it("keeps legacy verdicts without a findings field unchanged", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", undefined, [1], ["value is 40"]), verdict("approve", undefined)] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value is 40");
    expect(state.reviews[0]!.findings).toBeUndefined();
  });

  /*
  FNXC:AutonomousRunReviewFindings 2026-12-25-01:36:
  L1 (DealSpec#23 8052296740): live run 51699466332 ended in round 1 because a judgment finding about test coverage (no reproduction, escalate: true) escalated beside a controller-confirmed defect, which never reached the coder.
  Synthetic, task-neutral regressions: confirmed defects are corrected first; technically resolvable uncertainty (test coverage, unverified behavior) gets one bounded autonomous attempt per criterion; a genuine operator decision still prevents delivery.
  */
  describe("judgment findings: confirmed defects, resolvable uncertainty and operator decisions (L1)", () => {
    const coverage = (over: Record<string, unknown> = {}) => finding({ id: "COVERAGE", kind: "judgment", reproduction: undefined, criteria: [3], summary: "Tests do not demonstrably cover every required negative and boundary case", evidence: "No test exercises an empty input or a malformed value.", acceptance: "Tests assert the observable result of each required boundary case.", escalate: true, ...over });

    it("replays the live-run shape: the confirmed defect and the coverage concern both reach the coder in round 1, and the repaired candidate approves", async () => {
      const { state, coderPrompts, events } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding(), coverage()], [1, 3]), justifiedApprove([1, 3])] });
      expect(state.outcome).toBe("success");
      expect(state.reviews[0]!.escalation).toBeUndefined();
      expect(coderPrompts).toHaveLength(2);
      expect(coderPrompts[1]).toContain("value.txt does not contain 42");
      expect(coderPrompts[1]).toContain("Tests do not demonstrably cover every required negative and boundary case");
      expect(coderPrompts[1]).toContain("identify the specific missing cases");
      expect(state.reviews[0]!.judgmentResolution).toEqual({ findings: ["R1-F2"], criteria: [3] });
      expect(events.some((e) => e.startsWith("judgment-resolution:"))).toBe(true);
    });

    it("gives a judgment-only coverage concern one autonomous resolution attempt instead of escalating it", async () => {
      const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42", "42"], reviews: [verdict("revise", [coverage()], [3]), justifiedApprove([3])] });
      expect(state.outcome).toBe("success");
      expect(coderPrompts).toHaveLength(2);
      expect(reviewerPrompts).toHaveLength(2);
      expect(coderPrompts[1]).toContain("identify the specific missing cases");
    });

    it("bounds the attempt: the same unresolved concern on the same criterion escalates in the next round, and nothing is delivered", async () => {
      const { state, coderPrompts } = await run({ values: ["42", "42", "42"], reviews: [verdict("revise", [coverage()], [3]), verdict("revise", [coverage({ summary: "Boundary cases are still not covered by any test" })], [3])] });
      expect(state.outcome).toBe("review_escalated");
      expect(state.approval).toBeUndefined();
      expect(coderPrompts).toHaveLength(2);
      expect(state.reviews[1]!.escalation).toContain("R2-F1");
    });

    it("negative control: a genuine operator decision with no confirmed defect still escalates in round 1 and is never delivered", async () => {
      const decision = coverage({ summary: "Whether the export may include personal data is a product and privacy decision", evidence: "The specification is silent; both readings are plausible.", acceptance: "The operator decides." });
      const { state, coderPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [decision], [3])] });
      expect(state.outcome).toBe("review_escalated");
      expect(state.approval).toBeUndefined();
      expect(coderPrompts).toHaveLength(1);
    });

    it("negative control: coverage wording does not turn a security policy decision into resolvable uncertainty", async () => {
      const policy = coverage({ summary: "Test coverage of the authentication bypass is a security policy decision for the operator" });
      const { state, coderPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [policy], [3])] });
      expect(state.outcome).toBe("review_escalated");
      expect(coderPrompts).toHaveLength(1);
    });

    it("negative control: a pending operator judgment blocks approval even when the reviewer later drops it", async () => {
      const judgment = finding({ id: "POLICY", kind: "judgment", reproduction: undefined, criteria: [3], summary: "Retention period is a policy decision", evidence: "Not stated.", escalate: true });
      const { state } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding(), judgment], [1, 3]), justifiedApprove([1, 3])] });
      expect(state.outcome).toBe("review_escalated");
      expect(state.approval).toBeUndefined();
      expect(state.reviews[1]!.criteria?.find((c) => c.id === 3)?.met).toBe(false);
    });
  });

  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-25-01:49:
  L2 regression through the real pipeline: an approval whose evidence covers only the qualified mode of a multi-mode requirement is sent back for targeted completion (the existing mechanism), the reviewer's completed assessment finds the defect in the other mode, and the controller-confirmed finding is repaired before approval.
  Synthetic value task; nothing here is specific to any evaluation application.
  */
  describe("multi-mode requirement evidence (L2)", () => {
    const MODE_CRITERION = "value.txt contains exactly 42 (the number 42 in JSON)";
    const MODE_PLAN = json({ title: "Set value to 42", summary: "Write 42.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: [MODE_CRITERION], verifyCommand: null, installCommand: null, differential: null });
    const BOTH = "Default text output: value.txt reads 42; JSON view reports the number 42.";
    const ONLY_JSON = "JSON view reports the number 42.";
    const matrix = (ev: string, unmet: number[] = []) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: i < 2 ? ev : "checked" }));
    const modeVerdict = (v: "approve" | "revise", ev: string, findings: unknown[] = [], unmet: number[] = [], reversed: number[] = []) =>
      json({ verdict: v, summary: v === "approve" ? "Correct." : "Wrong value.", criteria: matrix(ev, unmet), issues: [], findings, ...(reversed.length ? { reversals: reversed.map((criterion) => ({ criterion, evidence: REVERSAL })) } : {}) });

    it("replays the live-run shape: a JSON-only approval is completed, the text-mode defect is confirmed and repaired, then approved", async () => {
      const { state, coderPrompts, reviewerPrompts } = await run({ plan: MODE_PLAN, values: ["40", "42"], reviews: [
        modeVerdict("approve", ONLY_JSON),
        modeVerdict("revise", "Default text output: value.txt reads 40, not 42; JSON view reports the number 42.", [finding({ criteria: [1, 2] })], [1, 2]),
        modeVerdict("approve", BOTH, [], [], [1, 2]),
      ] });
      expect(reviewerPrompts[1]).toContain("Complete these missing or unsupported assessments");
      expect(reviewerPrompts[1]).toMatch(/output mode/);
      expect(coderPrompts).toHaveLength(2);
      expect(coderPrompts[1]).toContain("value.txt does not contain 42");
      expect(state.outcome).toBe("success");
    });

    it("never approves on evidence from one mode: a reviewer that keeps citing only JSON does not deliver", async () => {
      const { state } = await run({ plan: MODE_PLAN, values: ["42"], reviews: [modeVerdict("approve", ONLY_JSON), modeVerdict("approve", ONLY_JSON), modeVerdict("approve", ONLY_JSON), modeVerdict("approve", ONLY_JSON)] });
      expect(state.approval).toBeUndefined();
      expect(state.outcome).not.toBe("success");
    });

    it("control: evidence covering every mode approves in one reviewer turn", async () => {
      const { state, reviewerPrompts } = await run({ plan: MODE_PLAN, values: ["42"], reviews: [modeVerdict("approve", BOTH)] });
      expect(state.outcome).toBe("success");
      expect(reviewerPrompts).toHaveLength(1);
    });
  });
});
