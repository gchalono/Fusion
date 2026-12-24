import { describe, expect, it } from "vitest";
import { reviewAssessmentGaps } from "../review-assessment.js";
import { completeReviewAssessmentPrompt } from "../prompts.js";

const tree = "a".repeat(40);
const candidate = (id: string, command: string) => ({ id, command, exitCode: 0, timedOut: false, workspace: { kind: "candidate" as const, tree } });

describe("criterion-specific review evidence recovery", () => {
  it("requests only missing assessments while requiring an explicit complete final verdict", () => {
    const prompt = completeReviewAssessmentPrompt(
      ["Behavior", "Tests", "Maintainability"], [2, 3], ["tests/test_cli.py", "csvstats/cli.py"], "python3 -m unittest discover -v: passed",
      [{ id: 1, met: true, evidence: "P1: command output matched" }],
    );
    expect(prompt).toContain("2. Tests");
    expect(prompt).toContain("3. Maintainability");
    expect(prompt).toContain("1. met: P1: command output matched");
    expect(prompt).toContain("complete JSON review with an explicit approve or revise verdict");
    expect(prompt).toContain("An evidence gap alone is not an implementation defect");
  });
  it("asks for omitted testing and maintainability assessments without treating them as defects", () => {
    const criteria = ["Behavior works", "Tests cover edge cases", "Maintainability follows clear layering"];
    const assessments = [{ id: 1, met: true, evidence: "P1: CLI invocation returned expected output" }];
    expect(reviewAssessmentGaps(criteria, assessments, [candidate("P1", "python3 -m csvstats sample.csv")], tree)).toEqual([2, 3]);
  });

  it("rejects multiline CSV output as evidence against README documentation", () => {
    const criteria = ["README.md documents usage with examples"];
    const assessments = [{ id: 1, met: false, evidence: "P3: multiline CSV output appeared split" }];
    expect(reviewAssessmentGaps(criteria, assessments, [candidate("P3", "python3 -m csvstats sample.csv")], tree)).toEqual([1]);
  });

  it("treats incomplete numeric boundary verification as an evidence gap, but keeps a demonstrated wrong classification actionable", () => {
    const criteria = ["Classify numeric data when every non-missing value parses as a number"];
    const probes = [candidate("P2", "python3 -m csvstats sample.csv"), candidate("P4", "python3 -m csvstats boundary.csv")];
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: false, evidence: "P2 only shows a simple value; boundary classification is not fully evidenced" }], probes, tree)).toEqual([1]);
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: false, evidence: "P4 observed a text classification for two valid numeric values" }], probes, tree)).toEqual([]);
    const failingProbe = { ...candidate("P5", "python3 -m csvstats boundary.csv"), exitCode: 1 };
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: false, evidence: "P5 raised the concrete assertion failure for scientific notation" }], [failingProbe], tree)).toEqual([]);
  });

  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-23-22:59:
  Hosted run 51444374564: met criteria citing a real candidate test run were re-opened because their text mentions README or maintainability, spending reviewer turns no bounded session has.
  The category heuristic applies to unmet judgements only; a met judgement needs one successful cited probe of the reviewed candidate tree.
  */
  it("keeps a complete met matrix that cites a successful candidate probe, whatever the criterion wording", () => {
    const criteria = ["Expose subtract(a,b), add regression tests and document README usage", "Maintainability: follows the repository's layering"];
    const assessments = [{ id: 1, met: true, evidence: "P1 printed 2; test_calc.py test_subtract; README.md" }, { id: 2, met: true, evidence: "P1 printed 2; calc.py reads cleanly" }];
    expect(reviewAssessmentGaps(criteria, assessments, [candidate("P1", "python3 -m unittest -q")], tree)).toEqual([]);
  });

  it("asks again for a met judgement whose cited probes failed, were never recorded or ran on another tree", () => {
    const criteria = ["Behavior works"];
    const failed = { ...candidate("P1", "python3 -m csvstats sample.csv"), exitCode: 1 };
    const stale = { ...candidate("P2", "python3 -m csvstats sample.csv"), workspace: { kind: "candidate" as const, tree: "b".repeat(40) } };
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P1 output matched" }], [failed], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P9 output matched" }], [], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P2 output matched" }], [stale], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "calc.py implements it" }], [], tree)).toEqual([]);
  });

  it("does not accept a base-reference probe as candidate evidence", () => {
    const criteria = ["Tests cover edge cases"];
    const base = { id: "P1", command: "python3 -m unittest discover -v", exitCode: 0, timedOut: false, workspace: { kind: "base_reference" as const, tree } };
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P1: tests passed" }], [base], tree)).toEqual([1]);
  });
});
