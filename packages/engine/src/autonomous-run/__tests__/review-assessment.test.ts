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
  FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15:
  Acceptance finding S1 (DealSpec#23 comment 8014014006): irrelevant, trivial, contradictory or insufficient evidence cannot support a met judgement.
  The compound-criterion fix stays: relevance accepts any category the criterion names, so hosted run 51444374564 (a compound calc criterion re-opened despite a real unit-test run) stays fixed.
  This replaces the 22:59 case "whatever the criterion wording", which encoded the over-relaxed rule (a maintainability-only criterion supported by a unit-test run).
  */
  it("keeps the compound calc criterion supported by a unit-test run (51444374564 stays fixed)", () => {
    const criteria = ["Expose subtract(a,b), preserve add(a,b), add regression tests and document README usage"];
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P1 ran test_subtract OK" }], [candidate("P1", "python3 -m unittest -q")], tree)).toEqual([]);
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P2 found the usage example" }], [candidate("P2", "grep -q subtract README.md")], tree)).toEqual([]);
  });

  it("does not accept a trivial cited probe for a met judgement", () => {
    const criteria = ["Behavior works", "README.md documents usage with examples"];
    for (const command of ["echo ok", "true", "ls -la", "exit 0"]) {
      expect(reviewAssessmentGaps(criteria.slice(0, 1), [{ id: 1, met: true, evidence: "P1 passed" }], [candidate("P1", command)], tree)).toEqual([1]);
    }
    // A file dump names the README but exercises nothing.
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P2 ran" }, { id: 2, met: true, evidence: "P1 shows the README" }], [candidate("P1", "cat README.md"), candidate("P2", "python3 -m csvstats sample.csv")], tree)).toEqual([2]);
  });

  it("treats evidence that admits a gap as a gap for a met judgement, even beside a valid probe", () => {
    const criteria = ["Behavior works"];
    const probes = [candidate("P1", "python3 -m csvstats sample.csv")];
    for (const evidence of ["P1 ran; could not verify the boundary case", "P1 printed output, not verified against the spec", "insufficient evidence beyond P1", "could not verify"]) {
      expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence }], probes, tree)).toEqual([1]);
    }
  });

  it("does not let a probe of another category support a single-category criterion", () => {
    const docs = ["README.md documents usage with examples"];
    expect(reviewAssessmentGaps(docs, [{ id: 1, met: true, evidence: "P1 printed the summary" }], [candidate("P1", "python3 -m csvstats sample.csv")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(docs, [{ id: 1, met: true, evidence: "P1 tests passed" }], [candidate("P1", "python3 -m unittest -q")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(docs, [{ id: 1, met: true, evidence: "P1 found the example" }], [candidate("P1", "grep -q 'csvstats sample.csv' README.md")], tree)).toEqual([]);
    const maintainability = ["Maintainability: follows the repository's layering"];
    expect(reviewAssessmentGaps(maintainability, [{ id: 1, met: true, evidence: "P1 tests passed" }], [candidate("P1", "python3 -m unittest -q")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(maintainability, [{ id: 1, met: true, evidence: "P1 parsed it" }], [candidate("P1", "python3 -c \"import ast; ast.parse(open('calc.py').read())\"")], tree)).toEqual([]);
  });

  it("does not accept contradictory evidence: a met judgement resting only on a failing or timed-out probe", () => {
    const criteria = ["Behavior works"];
    const timedOut = { ...candidate("P2", "python3 -m csvstats big.csv"), exitCode: null, timedOut: true };
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P2 started" }], [timedOut], tree)).toEqual([1]);
    // One supporting probe among the cited ones is enough.
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P1 failed before the fix context; P3 printed the expected summary" }], [{ ...candidate("P1", "python3 -m csvstats bad.csv"), exitCode: 2 }, candidate("P3", "python3 -m csvstats sample.csv")], tree)).toEqual([]);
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
