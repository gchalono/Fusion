/**
 * FNXC:AutonomousRunReview 2026-12-23-04:49:
 * Operator directive: validate reviewer capacity on the complete M1 requirement inventory, with grouped obligations and the bounded evidence the reviewer is asked for, and account for reasoning tokens instead of assuming the whole output allowance is available for the structured verdict.
 * The per-call output cap of the authorized M1 command (--max-output-tokens 12000) counts reasoning tokens, and a reviewer answer cut off by the cap fails as an incomplete provider response (wire-provider.ts).
 *
 * FNXC:AutonomousRunReview 2026-12-23-05:54:
 * Operator directive after M1 live run 51257291642: assess downstream reviewer capacity so that resolving the planner bottleneck does not move the failure to review.
 * The plan gate now admits exactly the plans whose worst-case verdict (review-capacity.ts) fits half the cap, so these tests pin the estimator itself: its verdicts are valid verdicts the production parser accepts, it is conservative against the measured tokenizer, and the prompted bounds it assumes are load-bearing.
 * Limitation (unchanged): the evidence and finding bounds are prompted, not enforced.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVIDENCE_WORDS_PER_REQUIREMENT, MAX_REVIEW_FINDINGS, REQUIREMENT_REVIEW_NOTE, STANDARD_CRITERIA, parsePlan, parseReview } from "../prompts.js";
import { estimateTokens, reviewVerdictBudget, reviewVerdictTokens, worstCaseApproval, worstCaseRevision } from "../review-capacity.js";
import { buildRequirementInventory, normalizeObligations, planGate } from "../requirement-inventory.js";
import { M1_OPERATOR_CHECKS, M1_PERMITTED_PATHS } from "./fixtures/m1-scope.js";

const FIXTURES = join(__dirname, "fixtures");
const PAYLOAD = readFileSync(join(FIXTURES, "ledgerline-execution-task.md"), "utf8");
const INVENTORY = buildRequirementInventory(PAYLOAD, M1_PERMITTED_PATHS);
const BUDGET = reviewVerdictBudget(12000);
const CAPACITY = { operatorChecks: M1_OPERATOR_CHECKS, standardCriteria: STANDARD_CRITERIA, budgetTokens: BUDGET };
/** The criteria the reviewer judges for the largest recorded M1 plan (run 51257291642's corrected plan, 26 entries citing every identifier, some repeatedly). */
const recorded = JSON.parse(readFileSync(join(FIXTURES, "m1-recorded-plans-2.json"), "utf8")).responses[1].content as string;
const CRITERIA = [...M1_OPERATOR_CHECKS, ...normalizeObligations(INVENTORY, parsePlan(recorded, PAYLOAD).acceptanceCriteria.slice(0, -STANDARD_CRITERIA.length)).obligations, ...STANDARD_CRITERIA];

describe("reviewer capacity: the verdict estimate the plan gate uses", () => {
  it("is half the per-call output cap, the other half reserved for reasoning", () => {
    expect(BUDGET).toBe(6000);
    expect(reviewVerdictBudget(48000)).toBe(24000);
  });

  it("models valid verdicts: the worst-case approval and revision parse as such with the production parser", () => {
    const approval = parseReview(worstCaseApproval(CRITERIA), CRITERIA, 1);
    expect(approval.malformed ?? []).toEqual([]);
    expect(approval.verdict).toBe("approve");
    const revision = parseReview(worstCaseRevision(CRITERIA), CRITERIA, 1);
    expect(revision.malformed ?? []).toEqual([]);
    expect(revision.verdict).toBe("revise");
    expect(revision.findings).toHaveLength(MAX_REVIEW_FINDINGS);
    expect(new Set(revision.findings!.flatMap((f) => f.criteria))).toEqual(new Set(CRITERIA.map((_, i) => i + 1)));
  });

  it("the largest recorded M1 plan fits, and the gate admits it", () => {
    expect(reviewVerdictTokens(CRITERIA)).toBeLessThanOrEqual(BUDGET);
    expect(planGate(parsePlan(recorded, PAYLOAD), true, STANDARD_CRITERIA.length, INVENTORY, CAPACITY)).toEqual([]);
  });

  it("is conservative: 3 bytes per token, where o200k measured 3.5-4.0 on these verdicts (Claude-2, DealSpec#23 7980757773)", () => {
    const text = worstCaseApproval(CRITERIA);
    expect(estimateTokens(text)).toBe(Math.ceil(Buffer.byteLength(text, "utf8") / 3));
    expect(estimateTokens(text)).toBeGreaterThan(Math.ceil(Buffer.byteLength(text, "utf8") / 3.5));
  });

  it("the prompted bounds are load-bearing: twice the evidence, or one finding per criterion, would not leave the reasoning reserve", () => {
    expect(estimateTokens(worstCaseApproval(CRITERIA, EVIDENCE_WORDS_PER_REQUIREMENT * 2))).toBeGreaterThan(BUDGET);
    expect(estimateTokens(worstCaseRevision(CRITERIA, CRITERIA.length))).toBeGreaterThan(BUDGET);
  });

  it("the reviewer is told the bounds, that unmet evidence may name its finding, and that the verdict shares the limit with its reasoning", () => {
    expect(REQUIREMENT_REVIEW_NOTE).toContain(`about ${EVIDENCE_WORDS_PER_REQUIREMENT} words per cited requirement`);
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/evidence may simply name its finding/);
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/together with your reasoning/);
    expect(REQUIREMENT_REVIEW_NOTE).toContain(`at most ${MAX_REVIEW_FINDINGS} findings`);
  });
});
