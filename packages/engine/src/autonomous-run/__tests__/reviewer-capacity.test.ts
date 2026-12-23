/**
 * FNXC:AutonomousRunReview 2026-12-23-04:49:
 * Operator directive: validate reviewer capacity on the complete M1 requirement inventory, with grouped obligations and the bounded evidence the reviewer is asked for, and account for reasoning tokens instead of assuming the whole output allowance is available for the structured verdict.
 * The per-call output cap of the authorized M1 command (--max-output-tokens 12000, live argv of run 51236857612) counts reasoning tokens, and a reviewer answer cut off by the cap fails as an incomplete provider response (wire-provider.ts).
 * Policy sized here: the structured verdict, at the structural worst case the plan gate admits, uses at most half of the cap; the other half is reserved for reasoning.
 * Token counts are estimated conservatively at one token per 3 UTF-8 bytes; JSON, paths and identifiers tokenize denser than prose, which runs nearer 4 bytes per token.
 * Limitation: the evidence and finding bounds are prompted, not enforced; this test sizes the contract the reviewer is given, not a live model's compliance with it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_REQUIREMENTS_PER_OBLIGATION, MAX_REVIEW_OBLIGATIONS } from "../plan-quality.js";
import { EVIDENCE_WORDS_PER_REQUIREMENT, MAX_REVIEW_FINDINGS, REQUIREMENT_REVIEW_NOTE, STANDARD_CRITERIA, parseReview } from "../prompts.js";
import { buildRequirementInventory, planGate, requiredRequirements } from "../requirement-inventory.js";

const M1_MAX_OUTPUT_TOKENS = 12000;
const REASONING_RESERVE = 0.5;
const OPERATOR_CHECKS = 3;
const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 3);

const PAYLOAD = readFileSync(join(__dirname, "fixtures", "ledgerline-execution-task.md"), "utf8");
const REQUIRED = requiredRequirements(buildRequirementInventory(PAYLOAD)).map((r) => r.id);

/** Evidence-like words of realistic length for this stack (paths, test names, statuses), about 9 characters on average. */
const VOCABULARY = ["test/api.test.js", "'rejects", "fractional", "amountCents'", "asserts", "400", "with", "the", "error", "envelope;", "src/validation.js", "isPositiveInteger()", "checks", "Number.isInteger", "POST", "/api/expenses", "returns", "201", "unwrapped", "body"];
const words = (count: number, seed: number) => Array.from({ length: count }, (_, i) => VOCABULARY[(i + seed) % VOCABULARY.length]).join(" ");

/** Structural worst case the plan gate admits: every planner entry cites the maximum number of identifiers (repeats allowed), so the verdict judges 96 requirements. */
function worstCaseCriteria(): string[] {
  const planner = Array.from({ length: MAX_REVIEW_OBLIGATIONS }, (_, i) => {
    const ids = Array.from({ length: MAX_REQUIREMENTS_PER_OBLIGATION }, (_, j) => REQUIRED[(i * MAX_REQUIREMENTS_PER_OBLIGATION + j) % REQUIRED.length]!);
    return `[${ids.join(", ")}] grouped behavior ${i + 1}`;
  });
  const operator = Array.from({ length: OPERATOR_CHECKS }, (_, i) => `Operator check ${i + 1}`);
  return [...operator, ...planner, ...STANDARD_CRITERIA];
}

const citedOf = (criterion: string) => [...new Set(criterion.match(/\bS-\d{3}\b/g) ?? [])];

function approval(criteria: readonly string[], evidenceWords: number): string {
  return "```json\n" + JSON.stringify({
    verdict: "approve",
    summary: words(40, 1),
    criteria: criteria.map((criterion, i) => {
      const cited = citedOf(criterion);
      return { id: i + 1, met: true, evidence: words(evidenceWords * Math.max(1, cited.length), i), ...(cited.length ? { requirements: Object.fromEntries(cited.map((id) => [id, true])) } : {}) };
    }),
    findings: [],
  }) + "\n```";
}

/** Worst revision: every criterion unmet; the brief blocking findings (at most MAX_REVIEW_FINDINGS) each name several criteria, and evidence names the finding. */
function revision(criteria: readonly string[], findingCount = MAX_REVIEW_FINDINGS): string {
  const findingOf = (criterionIndex: number) => criterionIndex % findingCount;
  return "```json\n" + JSON.stringify({
    verdict: "revise",
    summary: words(40, 2),
    criteria: criteria.map((criterion, i) => {
      const cited = citedOf(criterion);
      return { id: i + 1, met: false, evidence: `see F${findingOf(i) + 1}`, ...(cited.length ? { requirements: Object.fromEntries(cited.map((id, j) => [id, j > 0])) } : {}) };
    }),
    findings: Array.from({ length: findingCount }, (_, i) => ({
      id: `F${i + 1}`, severity: "major", kind: "reproducible", criteria: criteria.map((_, c) => c).filter((c) => findingOf(c) === i).map((c) => c + 1), file: "src/expenses.js", line: 100 + i,
      summary: words(20, i), expected: words(10, i + 1), actual: words(10, i + 2),
      reproduction: `node -e "fetch('http://127.0.0.1:3000/api/expenses',{method:'POST',body:JSON.stringify({amountCents:1.5})}).then(r=>process.exit(r.status===400?0:1))"`,
      evidence: words(EVIDENCE_WORDS_PER_REQUIREMENT, i + 3), acceptance: words(10, i + 4), escalate: false,
    })),
  }) + "\n```";
}

describe("reviewer capacity on the complete M1 inventory", () => {
  const criteria = worstCaseCriteria();
  const budget = M1_MAX_OUTPUT_TOKENS * (1 - REASONING_RESERVE);

  it("builds the structural worst case the plan gate admits: 24 grouped criteria covering all 65 required identifiers", () => {
    expect(REQUIRED).toHaveLength(65);
    const planner = criteria.slice(OPERATOR_CHECKS, -STANDARD_CRITERIA.length);
    expect(planGate({ title: "t", steps: ["s"], files: ["f"], acceptanceCriteria: [...planner, ...STANDARD_CRITERIA] }, true, STANDARD_CRITERIA.length, buildRequirementInventory(PAYLOAD))).toEqual([]);
    expect(criteria).toHaveLength(OPERATOR_CHECKS + MAX_REVIEW_OBLIGATIONS + STANDARD_CRITERIA.length);
    expect(planner.flatMap(citedOf)).toHaveLength(MAX_REVIEW_OBLIGATIONS * MAX_REQUIREMENTS_PER_OBLIGATION);
  });

  it("a full approval at the evidence bound parses and fits half the cap, leaving the rest for reasoning", () => {
    const text = approval(criteria, EVIDENCE_WORDS_PER_REQUIREMENT);
    const verdict = parseReview(text, criteria, 1);
    expect(verdict.malformed ?? []).toEqual([]);
    expect(verdict.verdict).toBe("approve");
    expect(verdict.criteria.every((c) => c.met)).toBe(true);
    expect(estimateTokens(text)).toBeLessThanOrEqual(budget);
  });

  it("a full revision, every criterion unmet and named by one of the bounded brief findings, parses and fits half the cap", () => {
    const text = revision(criteria);
    const verdict = parseReview(text, criteria, 1);
    expect(verdict.malformed ?? []).toEqual([]);
    expect(verdict.verdict).toBe("revise");
    expect(verdict.findings).toHaveLength(MAX_REVIEW_FINDINGS);
    expect(new Set(verdict.findings!.flatMap((f) => f.criteria))).toEqual(new Set(criteria.map((_, i) => i + 1)));
    expect(estimateTokens(text)).toBeLessThanOrEqual(budget);
  });

  it("the findings bound is load-bearing: one finding per unmet criterion would not leave the reasoning reserve", () => {
    expect(estimateTokens(revision(criteria, criteria.length))).toBeGreaterThan(budget);
  });

  it("the evidence bound is load-bearing: twice as much evidence per requirement would not leave the reasoning reserve", () => {
    expect(estimateTokens(approval(criteria, EVIDENCE_WORDS_PER_REQUIREMENT * 2))).toBeGreaterThan(budget);
  });

  it("the reviewer is told the bound, that unmet evidence may name its finding, and that the verdict shares the limit with its reasoning", () => {
    expect(REQUIREMENT_REVIEW_NOTE).toContain(`about ${EVIDENCE_WORDS_PER_REQUIREMENT} words per cited requirement`);
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/evidence may simply name its finding/);
    expect(REQUIREMENT_REVIEW_NOTE).toMatch(/together with your reasoning/);
    expect(REQUIREMENT_REVIEW_NOTE).toContain(`at most ${MAX_REVIEW_FINDINGS} findings`);
  });
});
