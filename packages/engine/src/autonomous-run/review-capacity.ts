/**
 * FNXC:AutonomousRunReview 2026-12-23-05:54:
 * Operator directive after M1 live run 51257291642 (corrected plan refused at 26 acceptance criteria against a cap of 24, while it cited all 65 requirements within the per-criterion grouping limit): derive planning limits from the actual downstream constraint instead of fixed counts.
 * The 24-criterion cap ("24-item bounded review contract", first in requirement-trace.ts of the PR60-63 assembly) and the 4-requirement grouping limit (a provisional choice, plan-quality.ts) were never measured; the only downstream constraint they stood in for is that the reviewer must return its whole verdict, every criterion and every cited requirement judged, in one model answer under the per-call output cap, which counts reasoning tokens (an answer cut off by the cap fails as an incomplete provider response, wire-provider.ts).
 * This module sizes that verdict deterministically: it renders the structural worst-case approval and revision a reviewer can be asked for (the same evidence and findings bounds the reviewer is prompted with) and estimates their tokens conservatively at one token per 3 UTF-8 bytes (o200k measured 3.5-4.0 bytes per token on these verdicts, Claude-2 DealSpec#23 7980757773).
 * A plan is admissible when that estimate fits the verdict budget: half the run's per-call output cap, the other half reserved for reasoning. The number of criteria and the size of a group are therefore no longer limits of their own; a duplicate citation or an uncited restatement costs capacity exactly as much as the verdict it adds.
 * Limitation: the evidence and findings bounds are prompted, not enforced; this sizes the contract the reviewer is given, not a live model's compliance with it.
 */

/** Evidence the reviewer is asked to keep per cited requirement (REQUIREMENT_REVIEW_NOTE). */
export const EVIDENCE_WORDS_PER_REQUIREMENT = 12;
/** Blocking findings a traced review may report; related defects are grouped (REQUIREMENT_REVIEW_NOTE). */
export const MAX_REVIEW_FINDINGS = 12;
/** Output cap assumed when a run has no budget (offline and mock runs); the authorized M1 command passes --max-output-tokens 12000. */
export const DEFAULT_OUTPUT_TOKENS_PER_CALL = 12000;
/** Share of the per-call output cap kept free for the reviewer's reasoning. */
export const REVIEW_REASONING_RESERVE = 0.5;

const REQUIREMENT_ID = /\bS-\d{3,}\b/g;
const citedOf = (criterion: string) => [...new Set(criterion.match(REQUIREMENT_ID) ?? [])];

/** Conservative token estimate: one token per 3 UTF-8 bytes. */
export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 3);

/** Tokens available to the structured verdict under a per-call output cap. */
export const reviewVerdictBudget = (maxOutputTokensPerCall: number = DEFAULT_OUTPUT_TOKENS_PER_CALL) => Math.floor(maxOutputTokensPerCall * (1 - REVIEW_REASONING_RESERVE));

/** Evidence-like words of realistic length for this stack (paths, test names, statuses), about 9 characters on average. */
const VOCABULARY = ["test/api.test.js", "'rejects", "fractional", "amountCents'", "asserts", "400", "with", "the", "error", "envelope;", "src/validation.js", "isPositiveInteger()", "checks", "Number.isInteger", "POST", "/api/expenses", "returns", "201", "unwrapped", "body"];
const words = (count: number, seed: number) => Array.from({ length: count }, (_, i) => VOCABULARY[(i + seed) % VOCABULARY.length]).join(" ");

/** Worst-case approval: every criterion met, with evidence at the prompted bound for each cited requirement (or once for an uncited criterion). */
export function worstCaseApproval(criteria: readonly string[], evidenceWords = EVIDENCE_WORDS_PER_REQUIREMENT): string {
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

/** Worst-case revision: every criterion unmet and named by one of the bounded, brief, grouped findings; unmet evidence names its finding. */
export function worstCaseRevision(criteria: readonly string[], findingCount = MAX_REVIEW_FINDINGS): string {
  const findingOf = (criterionIndex: number) => criterionIndex % findingCount;
  return "```json\n" + JSON.stringify({
    verdict: "revise",
    summary: words(40, 2),
    criteria: criteria.map((criterion, i) => {
      const cited = citedOf(criterion);
      return { id: i + 1, met: false, evidence: `see F${findingOf(i) + 1}`, ...(cited.length ? { requirements: Object.fromEntries(cited.map((id, j) => [id, j > 0])) } : {}) };
    }),
    findings: Array.from({ length: Math.min(findingCount, Math.max(1, criteria.length)) }, (_, i) => ({
      id: `F${i + 1}`, severity: "major", kind: "reproducible", criteria: criteria.map((_, c) => c).filter((c) => findingOf(c) === i).map((c) => c + 1), file: "src/expenses.js", line: 100 + i,
      summary: words(20, i), expected: words(10, i + 1), actual: words(10, i + 2),
      reproduction: `node -e "fetch('http://127.0.0.1:3000/api/expenses',{method:'POST',body:JSON.stringify({amountCents:1.5})}).then(r=>process.exit(r.status===400?0:1))"`,
      evidence: words(EVIDENCE_WORDS_PER_REQUIREMENT, i + 3), acceptance: words(10, i + 4), escalate: false,
    })),
  }) + "\n```";
}

/** Estimated tokens of the largest verdict the reviewer can be asked to return for these criteria (all of them: operator, planner, controller-added and standard). */
export const reviewVerdictTokens = (criteria: readonly string[]) => Math.max(estimateTokens(worstCaseApproval(criteria)), estimateTokens(worstCaseRevision(criteria)));
