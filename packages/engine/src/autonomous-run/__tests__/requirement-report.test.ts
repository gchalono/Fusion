import { describe, expect, it } from "vitest";
import { createRequirements, withOperatorProof, withReviewAssessments } from "../requirement-trace.js";
import { renderReport } from "../report.js";
import type { RunState } from "../pipeline.js";

function fixture(): RunState {
  const blank = () => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 });
  const rows = createRequirements(["subtract is correct"], ["update the public API client"]);
  return {
    version: 1, runId: "run-1", runDir: "/tmp/run-1", task: "Update API and behavior", repo: "/tmp/repo",
    createdAt: "", updatedAt: "", phase: "done", completedPhases: [], verifications: [], reviews: [],
    filesChanged: [], models: {}, usage: { planner: blank(), coder: blank(), reviewer: blank() },
    requirements: withReviewAssessments(rows, 1, rows.map(r => ({ id: r.reviewIndex, met: true, evidence: "the reviewer read a test" }))),
  };
}
describe("requirement proof provenance in final report", () => {
  it("does not turn unanimous reviewer assertions into independent proof", () => {
    const text = renderReport(fixture());
    expect(text).toContain("OP-001");
    expect(text).toContain("REQ-001");
    expect(text).toContain("not independently proven by the operator contract");
    expect(text).not.toContain("operator behavior on");
  });
  it("marks only operator procedures observed on the exact approved tree as independently proven", () => {
    const state = fixture();
    const tree = "a".repeat(40);
    state.requirements = withOperatorProof(state.requirements!, tree);
    state.approval = { tree, diffSha256: "0".repeat(64), round: 1, at: "" };
    state.behaviorEvidence = { tree, baseCommit: "b".repeat(40), policyDigest: "c".repeat(64),
      challenge: { secretDigest: "d".repeat(64), replayed: 0 }, observations: [] } as unknown as NonNullable<RunState["behaviorEvidence"]>;
    const rows = renderReport(state).split("\n");
    expect(rows.find(x => x.startsWith("| OP-001 |"))).toContain("operator behavior on");
    expect(rows.find(x => x.startsWith("| REQ-001 |"))).toContain("not independently proven");
  });
  // FNXC:AutonomousRunIntegration 2026-12-23-19:15: a partial delivery from a staged run names the verified and unverified plan tasks.
  it("names verified and unverified staged tasks on a partial unverified delivery", () => {
    const state = fixture();
    state.plan = { title: "t", summary: "", steps: [], files: [], acceptanceCriteria: [], raw: "",
      tasks: [{ id: "T1", title: "a", dependsOn: [], deliverables: ["a"], acceptance: ["x"] }, { id: "T2", title: "b", dependsOn: ["T1"], deliverables: ["b"], acceptance: ["y"] }] } as unknown as NonNullable<RunState["plan"]>;
    state.taskProgress = { T1: { status: "verified", fingerprints: {}, turns: 1 } } as unknown as RunState["taskProgress"];
    state.deliveredAs = "unverified";
    state.outcome = "failed";
    state.verifications = [{ passed: false } as unknown as RunState["verifications"][number]];
    const text = renderReport(state, { forPullRequest: true });
    expect(text).toContain("UNVERIFIED DELIVERY: not accepted.");
    expect(text).toContain("- **Execution outcome:** partial_delivery");
    expect(text).toContain("- **Staged tasks:** 1/2 verified (T1); not verified: T2");
  });
  // FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: a spec-only run states that its verification is repository tests and internal review, never independent correctness.
  it("reports a spec-only run's verification basis and claims no operator proof", () => {
    const state = fixture();
    const tree = "a".repeat(40);
    state.requirements = withReviewAssessments(createRequirements([], ["update the public API client"], [], { specOnly: true }), 1, [{ id: 1, met: true, evidence: "read" }]);
    state.approval = { tree, diffSha256: "0".repeat(64), round: 1, at: "" };
    state.behaviorEvidence = { tree, baseCommit: "b".repeat(40), policyDigest: "c".repeat(64), challenge: { secretDigest: "", replayed: 0 }, observations: [], oracle: "none" };
    const text = renderReport(state);
    expect(text).toContain("- **Verification basis:** spec-only");
    expect(text).toContain("correctness is not independently established");
    expect(text).not.toContain("OP-001");
    expect(text).not.toContain("operator behavior on");
  });
  it("reports an oracle-backed run's verification basis with its operator check count", () => {
    expect(renderReport(fixture())).toContain("- **Verification basis:** operator oracle — 1 operator behavioral check(s)");
  });
});
