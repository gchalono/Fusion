import { describe, expect, it } from "vitest";
import { assessmentEvidenceGap, reviewAssessmentGaps } from "../review-assessment.js";
import { completeReviewAssessmentPrompt, STANDARD_CRITERIA } from "../prompts.js";

const tree = "a".repeat(40);
const candidate = (id: string, command: string) => ({ id, command, exitCode: 0, timedOut: false, workspace: { kind: "candidate" as const, tree } });

describe("criterion-specific review evidence recovery", () => {
  /*
  FNXC:AutonomousRunReviewConvergence 2026-12-25-03:34:
  Review-contract simplification: the controller keeps every recorded assessment and assembles the final verdict itself, so a completion turn asks only for the missing criteria and an overall verdict; it no longer asks the reviewer to restate the full matrix.
  */
  it("requests only missing assessments and an overall verdict, keeping the recorded assessments without restating them", () => {
    const prompt = completeReviewAssessmentPrompt(
      ["Behavior", "Tests", "Maintainability"], [2, 3], ["tests/test_cli.py", "csvstats/cli.py"], "python3 -m unittest discover -v: passed",
      [{ id: 1, met: true, evidence: "P1: command output matched" }],
    );
    expect(prompt).toContain("2. Tests");
    expect(prompt).toContain("3. Maintainability");
    expect(prompt).toContain("recorded your other assessments (1. met) and keeps them; do not restate them");
    expect(prompt).toContain('"verdict": "approve" | "revise"');
    expect(prompt).not.toContain("complete JSON review");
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
    // A listing names the README but reads nothing; a file dump exercises no behavior.
    expect(reviewAssessmentGaps(criteria, [{ id: 1, met: true, evidence: "P2 ran" }, { id: 2, met: true, evidence: "P1 shows the README" }], [candidate("P1", "ls -la README.md"), candidate("P2", "python3 -m csvstats sample.csv")], tree)).toEqual([2]);
    expect(reviewAssessmentGaps(criteria.slice(0, 1), [{ id: 1, met: true, evidence: "P1 shows the code" }], [candidate("P1", "cat csvstats/stats.py")], tree)).toEqual([1]);
  });

  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-24-01:40:
  Operator directive after live run 51481197233: relevant source inspection is maintainability and documentation evidence, never behavioral evidence.
  The S1 case above formerly asserted that `cat README.md` cannot support a documentation-only criterion; that encoded the rule this directive changes, so the README dump moved here as accepted evidence and the trivial case keeps a listing and a behavior criterion.
  */
  it("accepts a successful inspection of the relevant files for documentation and maintainability criteria only", () => {
    const maintainability = STANDARD_CRITERIA.find((c) => c.startsWith("Maintainability"))!;
    const docs = "README.md documents installation-free usage with concrete examples";
    expect(reviewAssessmentGaps([maintainability], [{ id: 1, met: true, evidence: "P4: stats.py holds summarization; cli.py only parses and prints" }], [candidate("P4", "cat csvstats/stats.py csvstats/cli.py")], tree)).toEqual([]);
    expect(reviewAssessmentGaps([maintainability], [{ id: 1, met: true, evidence: "P4 read the CLI" }], [candidate("P4", "cd csvstats && sed -n '1,80p' cli.py")], tree)).toEqual([]);
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P5 shows the usage examples" }], [candidate("P5", "head -40 README.md")], tree)).toEqual([]);
    // Inspection of a file the criterion is not about, a write disguised as a read, a failed or timed-out read, and another tree stay gaps.
    expect(reviewAssessmentGaps([maintainability], [{ id: 1, met: true, evidence: "P1 read it" }], [candidate("P1", "cat README.md")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P1 read it" }], [candidate("P1", "cat > README.md")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P1 read it" }], [{ ...candidate("P1", "cat README.md"), exitCode: 1 }], tree)).toEqual([1]);
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P1 read it" }], [{ ...candidate("P1", "cat README.md"), timedOut: true }], tree)).toEqual([1]);
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P1 read it" }], [{ ...candidate("P1", "cat README.md"), workspace: { kind: "candidate" as const, tree: "b".repeat(40) } }], tree)).toEqual([1]);
    // Behavioral and test criteria keep strict executable evidence, also when they mention documentation.
    expect(reviewAssessmentGaps(["Tests cover the header-only case"], [{ id: 1, met: true, evidence: "P1 shows the test" }], [candidate("P1", "cat tests/test_cli.py")], tree)).toEqual([1]);
    expect(reviewAssessmentGaps(["Expose subtract(a,b), add regression tests and document README usage"], [{ id: 1, met: true, evidence: "P1 shows the README" }], [candidate("P1", "cat README.md calc.py")], tree)).toEqual([1]);
    // Evidence-gap wording beside an inspection is still a gap.
    expect(reviewAssessmentGaps([docs], [{ id: 1, met: true, evidence: "P1 read it; could not verify the examples" }], [candidate("P1", "cat README.md")], tree)).toEqual([1]);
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

/*
FNXC:AutonomousRunReviewEvidence 2026-12-25-01:49:
L2 (DealSpec#23 8052296740): live run 51699466332 judged a requirement met on evidence from one output mode (the JSON view) while the other mode (the default text view) printed the wrong thing.
Synthetic, task-neutral cases: a met judgement on a requirement that names several output modes, or qualifies one mode in a parenthetical (so the main clause covers the default output too), must cite evidence for every mode; an unmet judgement needs only one failing mode.
*/
describe("multi-mode requirement evidence (L2)", () => {
  const met = (evidence: string) => ({ id: 1, met: true, evidence });
  const qualified = "An empty input reports a count of 0 and no average (null in JSON)";
  it("does not accept evidence from the qualified mode alone for a requirement whose main clause covers the default output", () => {
    expect(assessmentEvidenceGap(qualified, met("JSON output for an empty file shows count 0 and average null"), [], tree)).toMatch(/output mode/);
  });
  it("accepts evidence that covers the default output and the qualified mode", () => {
    expect(assessmentEvidenceGap(qualified, met("Default text output prints count 0 with no average line; JSON output shows average null"), [], tree)).toBeUndefined();
  });
  it("accepts a cited probe of the default output beside the qualified-mode evidence", () => {
    const probes = [candidate("P1", "python3 -m tool empty.csv"), candidate("P2", "python3 -m tool --json empty.csv")];
    expect(assessmentEvidenceGap(qualified, met("P1 shows count 0 and no average; P2 JSON shows average null"), probes, tree)).toBeUndefined();
    expect(assessmentEvidenceGap(qualified, met("P2 JSON shows count 0 and average null"), probes, tree)).toMatch(/output mode/);
  });
  it("requires each explicitly named mode: error stream and exit status", () => {
    const criterion = "A missing file prints an error to stderr and exits with status 2";
    expect(assessmentEvidenceGap(criterion, met("stderr shows 'file not found'"), [], tree)).toMatch(/exit status/);
    expect(assessmentEvidenceGap(criterion, met("stderr shows 'file not found' and the exit status is 2"), [], tree)).toBeUndefined();
  });
  it("lets an unmet judgement rest on one failing mode", () => {
    expect(assessmentEvidenceGap(qualified, { id: 1, met: false, evidence: "Text output prints 'average: null' instead of omitting it" }, [], tree)).toBeUndefined();
  });
  it("leaves single-mode requirements and the standard criteria unchanged", () => {
    expect(assessmentEvidenceGap("The --json flag prints a JSON object with count and average", met("JSON object has both keys"), [], tree)).toBeUndefined();
    for (const criterion of STANDARD_CRITERIA) expect(assessmentEvidenceGap(criterion, met("checked"), [], tree)).toBeUndefined();
  });
  it("tells the reviewer why a criterion needs completion", () => {
    const prompt = completeReviewAssessmentPrompt([qualified], [1], [], "ok", [], new Map([[1, "the met judgement's evidence does not cover the default output"]]));
    expect(prompt).toContain("does not cover the default output");
  });
  // FNXC:AutonomousRunReviewConvergence 2026-12-25-21:07: LV10-2 — a gap names the evidence that would settle it, in the controller's own categories; a reason with no category adds no hint.
  it("names the probe that would settle each evidence gap", () => {
    const reasons = new Map([
      [1, "the cited probe does not assess the criterion's tests evidence"],
      [2, "P3 is not recorded by this reviewer"],
      [3, "the cited probe does not assess the criterion's documentation evidence"],
    ]);
    const prompt = completeReviewAssessmentPrompt(["tests cover the cases", "the program works", "README documents usage"], [1, 2, 3], [], "ok", [], reasons);
    expect(prompt).toMatch(/1\. tests cover the cases \[controller: the cited probe does not assess the criterion's tests evidence; to settle it: run the test suite/);
    expect(prompt).toMatch(/2\. the program works \[controller: P3 is not recorded by this reviewer; to settle it: probe ids from earlier rounds or sessions do not count/);
    expect(prompt).toMatch(/3\. README documents usage \[controller: [^\]]*; to settle it: read the documentation file/);
    expect(completeReviewAssessmentPrompt([qualified], [1], [], "ok", [], new Map([[1, "the met judgement's evidence does not cover the default output"]]))).not.toContain("to settle it");
  });
});
