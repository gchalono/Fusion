/**
 * FNXC:AutonomousRunReview 2026-12-23-08:04:
 * Operator directive after M1 live run 51277139284: a reviewer that reverses a rejection without new implementation changes or test evidence must justify the reversal explicitly, and the coder and reviewer are held to general test-quality rules (real interface, specification-derived negative and boundary cases, repeatable isolated state).
 * These cases pin the parser contract (parseReview with a ReversalGuard) and the instructions each role receives; the end-to-end paths are in quality-functional.e2e.slow.test.ts.
 */
import { describe, expect, it } from "vitest";
import { CODER_SYSTEM_PROMPT, codingPrompt, MIN_REVERSAL_EVIDENCE_CHARS, parseReview, PLANNER_SYSTEM_PROMPT, PROBE_REVIEW_ADDENDUM, reviewPrompt, REVIEWER_SYSTEM_PROMPT, reversalNote, scopeRepairPrompt, STANDARD_CRITERIA, TEST_QUALITY_RULES, type Plan } from "../prompts.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const CRITERIA = ["GET /items returns the stored items", "POST /items rejects a body over 1 KB with 413", ...STANDARD_CRITERIA];
const allMet = () => CRITERIA.map((_, i) => ({ id: i + 1, met: true, evidence: "probe output" }));
const approve = (extra: Record<string, unknown> = {}) => json({ verdict: "approve", summary: "ok", criteria: allMet(), findings: [], ...extra });
const EVIDENCE = "curl -s -o /dev/null -w '%{http_code}' -d @2kb.json localhost:$PORT/items printed 413";
const plan: Plan = { title: "t", summary: "s", steps: ["x"], files: ["src/app.js"], acceptanceCriteria: CRITERIA, raw: "" };

describe("parseReview: reversing a same-diff rejection needs explicit evidence", () => {
  it("treats an approval that silently reverses a criterion judged unmet on the identical diff as malformed", () => {
    const v = parseReview(approve(), CRITERIA, 2, [], { round: 1, criteria: [2] });
    expect(v.verdict).toBe("revise");
    expect(v.malformed?.join(" ")).toMatch(/approves criteria 2 that round 1 judged unmet on this identical diff/);
  });

  it("approves when every reversed criterion carries a justification, and returns it for the record", () => {
    const v = parseReview(approve({ reversals: [{ criterion: 2, evidence: EVIDENCE }] }), CRITERIA, 2, [], { round: 1, criteria: [2] });
    expect(v.verdict).toBe("approve");
    expect(v.reversals).toEqual([{ criterion: 2, evidence: EVIDENCE }]);
  });

  it("does not count a justification too short to carry evidence, or one for another criterion", () => {
    expect(parseReview(approve({ reversals: [{ criterion: 2, evidence: "x".repeat(MIN_REVERSAL_EVIDENCE_CHARS - 1) }] }), CRITERIA, 2, [], { round: 1, criteria: [2] }).verdict).toBe("revise");
    expect(parseReview(approve({ reversals: [{ criterion: 1, evidence: EVIDENCE }] }), CRITERIA, 2, [], { round: 1, criteria: [1, 2] }).malformed?.join(" ")).toMatch(/approves criteria 2 that/);
  });

  it("asks nothing extra when the diff changed (no guard) or the criterion stays unmet", () => {
    expect(parseReview(approve(), CRITERIA, 2).verdict).toBe("approve");
    const revise = json({ verdict: "revise", summary: "s", criteria: CRITERIA.map((_, i) => ({ id: i + 1, met: i !== 1, evidence: "e" })), issues: ["413 missing"] });
    const v = parseReview(revise, CRITERIA, 2, [], { round: 1, criteria: [2] });
    expect(v.verdict).toBe("revise");
    expect(v.malformed).toBeUndefined();
  });

  // FNXC:AutonomousRunReview 2026-12-23-08:11: a same-round second answer is held to the first answer's unmet criteria (Claude-2 review of 78e19ad8).
  it("applies to a same-round re-check that flips the first answer, with or without a same-diff round", () => {
    expect(parseReview(approve(), CRITERIA, "2r", [], { criteria: [2], firstAnswer: true }).malformed?.join(" ")).toMatch(/approves criteria 2 that your first answer in this round judged unmet/);
    expect(parseReview(approve(), CRITERIA, "2r", [], { round: 1, criteria: [1, 2], firstAnswer: true }).malformed?.join(" ")).toMatch(/approves criteria 1, 2 that round 1 \(on this identical diff\) or your first answer in this round judged unmet/);
    expect(parseReview(approve({ reversals: [{ criterion: 2, evidence: EVIDENCE }] }), CRITERIA, "2r", [], { criteria: [2], firstAnswer: true }).verdict).toBe("approve");
    expect(reversalNote({ criteria: [2], firstAnswer: true })).toContain("Criteria 2 were judged unmet: your first answer in this round judged unmet");
    expect(reversalNote(undefined)).toBe("");
  });

  it("never asks the coder to change a default the assignment specifies to keep data out of the repository", () => {
    expect(CODER_SYSTEM_PROMPT).toContain("Never change a default the assignment specifies");
    expect(scopeRepairPrompt([{ path: "data.json", kind: "unauthorized-path" }], { "src/app.js": "A" }, "npm test")).toContain("without changing any default the assignment specifies");
  });

  it("tells the reviewer up front which criteria a reversal must justify", () => {
    expect(reviewPrompt("task", plan, "diff", "ok", [], { round: 1, criteria: [2] })).toContain("This diff is byte-identical to the one round 1 reviewed, which judged criteria 2 unmet");
    expect(reviewPrompt("task", plan, "diff", "ok")).not.toContain("byte-identical");
  });
});

describe("test-quality instructions reach every role", () => {
  it("holds the Tests criterion to the real interface, specification-derived negative and boundary cases, and repeatability", () => {
    expect(STANDARD_CRITERIA[0]).toContain(TEST_QUALITY_RULES);
    for (const rule of ["real interface", "real requests to a server the test starts on an ephemeral port", "values just past each limit", "access to another user's data", "passes when run twice in a row"]) expect(TEST_QUALITY_RULES).toContain(rule);
  });

  it("gives the planner, coder and reviewer the same rules, and the reviewer an evidence requirement per material criterion", () => {
    for (const prompt of [PLANNER_SYSTEM_PROMPT, CODER_SYSTEM_PROMPT, REVIEWER_SYSTEM_PROMPT]) expect(prompt).toContain(TEST_QUALITY_RULES);
    expect(CODER_SYSTEM_PROMPT).toContain("In-process calls to handlers may supplement real-interface tests but never replace them");
    expect(REVIEWER_SYSTEM_PROMPT).toContain("Every material criterion needs evidence that supports it");
    expect(PROBE_REVIEW_ADDENDUM).toContain("Run the test suite a second time to check it is repeatable");
  });

  it("lists the operator-permitted paths in the coder's first prompt only when a scope exists", () => {
    const withScope = codingPrompt("task", plan, "npm test", false, undefined, { "src/app.js": "A", "README.md": "M" });
    expect(withScope).toContain("File scope: only these operator-permitted paths may be created (A) or modified (M)");
    expect(withScope).toContain("- README.md (M)\n- src/app.js (A)");
    expect(codingPrompt("task", plan, "npm test", false)).not.toContain("File scope");
  });
});
