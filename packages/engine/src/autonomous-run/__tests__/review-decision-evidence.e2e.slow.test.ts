/**
 * FNXC:AutonomousRunEvidence 2026-12-24-01:53:
 * Acceptance criterion A6 (DealSpec#23 comment 8016486489): the controller's per-criterion decisions in the executed-evidence passes are persisted, so an evaluator can verify the decision the engine took, not only recompute it.
 * FNXC:AutonomousRunEvidence 2026-12-24-02:04: acceptance reply 8016894041, each decision carries its cited probe ids and categories, and the round ends with a "final" disposition entry.
 * Actual Fusion controller, scripted OpenAI-compatible server, OS sandbox and local bare Git (the traced probe-mode configuration of the live csvstats run).
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();

interface Decision { criterion: number; met: boolean | null; decision: string; reason?: string; evidence: string[]; categories: string[]; asked?: boolean }
interface DecisionEntry { round: number; pass: string; candidateFingerprint?: string; outcome?: string; routedFindings?: string[]; criteria: Decision[] }
interface ProbeEntry { round: number; status: string; candidateFingerprint?: string; probes: Array<{ id: string; command: string; exitCode: number | null; timedOut: boolean; workspace?: { kind: string; tree: string } }> }

describe("reviewer decision evidence in a traced probe review", () => {
  it("persists the evidence check, the retry and the probes each decision rests on", () => {
    const r = runScenario("review-evidence-recovered");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const decisions = r.state.reviewDecisions as DecisionEntry[];
    const check = decisions.find((d) => d.pass === "evidence-check")!;
    const retry = decisions.find((d) => d.pass === "evidence-retry")!;
    // The first approval cited no probe: every met criterion was unsupported, each with the rule's reason.
    expect(check.criteria.length).toBeGreaterThan(0);
    expect(check.criteria.every((c) => c.decision === "unsupported" && typeof c.reason === "string" && c.reason.length > 0)).toBe(true);
    // The retry is decided for exactly the criteria the check sent back, and supports each on a cited probe.
    expect(retry.criteria.map((c) => c.criterion)).toEqual(check.criteria.map((c) => c.criterion));
    expect(retry.criteria.every((c) => c.decision === "supported" && c.met === true)).toBe(true);
    expect(retry.criteria.every((c) => c.asked === true && c.categories.length > 0)).toBe(true);
    // Every pass is bound to the candidate the approval fingerprinted, and the cited probes are recorded on it.
    expect(new Set(decisions.map((d) => d.candidateFingerprint))).toEqual(new Set([r.state.approval.diffSha256]));
    const probes = (r.state.reviewProbes as ProbeEntry[]).find((e) => e.round === 1)!;
    expect(probes).toMatchObject({ status: "completed", candidateFingerprint: r.state.approval.diffSha256 });
    const cited = new Set((r.state.reviews[0].criteria as Array<{ evidence: string }>).flatMap((c) => c.evidence.match(/\bP\d+\b/g) ?? []));
    expect(cited.size).toBeGreaterThan(0);
    for (const id of cited) {
      const probe = probes.probes.find((p) => p.id === id);
      expect(probe, `${id} is cited but not recorded`).toBeDefined();
      expect(probe).toMatchObject({ exitCode: 0, timedOut: false, workspace: { kind: "candidate", tree: r.state.approval.diffSha256 } });
    }
    // Each retry decision names the probes it rests on, and each resolves to a successful probe of the approved candidate.
    for (const c of retry.criteria) {
      expect(c.evidence.length, `criterion ${c.criterion} cites no probe`).toBeGreaterThan(0);
      for (const id of c.evidence) expect(probes.probes.find((p) => p.id === id)).toMatchObject({ exitCode: 0, timedOut: false, workspace: { kind: "candidate", tree: r.state.approval.diffSha256 } });
    }
    // The round closes with its disposition, tied to the same round and candidate.
    expect(decisions.at(-1)).toMatchObject({ round: 1, pass: "final", outcome: "approve", candidateFingerprint: r.state.approval.diffSha256 });
    // The same decisions are in events.jsonl.
    expect(r.events.filter((e: string) => e.startsWith("review-decisions:round 1 evidence-"))).toHaveLength(2);
  });

  /*
  FNXC:AutonomousRunEvidence 2026-12-24-09:13:
  Integrated successor (R-A + R-B): the live-run shape where a round's assessment stays incomplete, the controller routes a confirmed finding to the coder, and a fresh review of the repaired candidate approves.
  Every pass of both rounds is preserved and bound to the candidate it judged, so the corrective decision and the later approval are reconstructable from state.json alone.
  */
  it("keeps every pass of an incomplete round that routes a confirmed finding, bound to the pre-repair candidate", () => {
    const r = runScenario("review-incomplete-repair");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const decisions = r.state.reviewDecisions as DecisionEntry[];
    const [first, second] = r.state.reviews as Array<{ diffSha256: string }>;
    const passes1 = decisions.filter((d) => d.round === 1).map((d) => d.pass);
    expect(passes1.slice(0, 3)).toEqual(["initial", "completion-1", "completion-2"]);
    expect(passes1.at(-1)).toBe("final");
    expect(passes1.filter((p) => p === "final")).toHaveLength(1);
    for (const d of decisions.filter((e) => e.round === 1)) expect(d.candidateFingerprint).toBe(first!.diffSha256);
    // Each completion pass names the criterion it re-asked.
    for (const pass of ["completion-1", "completion-2"]) expect(decisions.find((d) => d.round === 1 && d.pass === pass)!.criteria.filter((c) => c.asked).map((c) => c.criterion)).toEqual([5]);
    // The corrective decision: a repair, naming the routed finding, with criterion 1 unmet.
    const final1 = decisions.find((d) => d.round === 1 && d.pass === "final")!;
    expect(final1).toMatchObject({ outcome: "revise", routedFindings: ["R1-F1"] });
    expect(final1.criteria.find((c) => c.criterion === 1)).toMatchObject({ met: false });
    // Round 2 judged the repaired candidate and closed with the approval of exactly that candidate.
    const final2 = decisions.find((d) => d.round === 2 && d.pass === "final")!;
    expect(final2).toMatchObject({ outcome: "approve", candidateFingerprint: r.state.approval.diffSha256 });
    expect(second!.diffSha256).toBe(r.state.approval.diffSha256);
    expect(final2.candidateFingerprint).not.toBe(final1.candidateFingerprint);
    // Each round's probes are recorded on the candidate it reviewed.
    const probes = r.state.reviewProbes as ProbeEntry[];
    expect(probes.map((e) => [e.round, e.status, e.candidateFingerprint])).toEqual([[1, "completed", first!.diffSha256], [2, "completed", second!.diffSha256]]);
  });
  /*
  FNXC:AutonomousRunEvidence 2026-12-24-10:08:
  Review successor D3 (DealSpec#23 comment 8028572582) adds a third completion turn that asks only for the final verdict once no gap is left.
  Its decisions are persisted as their own "completion-3" pass, so an evaluator can see that the verdict came from that turn rather than from an earlier pass.
  */
  /*
  FNXC:AutonomousRunReview 2026-12-25-04:34:
  Review simplification (DealSpec#23): the D3 final-verdict turn is removed. Once the completion turns fill the matrix the controller assembles the verdict, so round 1 has no "completion-3" pass: it closes with the final disposition right after the completion that filled the matrix.
  */
  it("closes the round with the controller-assembled verdict right after the completion that fills the matrix, and records the round-2 prior-finding check on the repaired candidate", () => {
    const r = runScenario("review-assembled-verdict");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const decisions = r.state.reviewDecisions as DecisionEntry[];
    const [first, second] = r.state.reviews as Array<{ diffSha256: string }>;
    const passes1 = decisions.filter((d) => d.round === 1).map((d) => d.pass);
    // "evidence-check" is the controller's own probe-citation check of the assembled matrix (no reviewer turn); no completion-3 or evidence-retry turn follows.
    expect(passes1).toEqual(["initial", "completion-1", "completion-2", "evidence-check", "final"]);
    for (const d of decisions.filter((e) => e.round === 1)) expect(d.candidateFingerprint).toBe(first!.diffSha256);
    for (const pass of ["completion-1", "completion-2"]) expect(decisions.find((d) => d.round === 1 && d.pass === pass)!.criteria.filter((c) => c.asked).map((c) => c.criterion)).toEqual([5]);
    // The confirmed finding takes the ordinary path (issues to the coder), not the incomplete-assessment routing, so the final record names no routed finding.
    const final1 = decisions.find((d) => d.round === 1 && d.pass === "final")!;
    expect(final1).toMatchObject({ outcome: "revise" });
    expect(final1.routedFindings).toBeUndefined();
    expect(decisions.find((d) => d.round === 2 && d.pass === "final")).toMatchObject({ outcome: "approve", candidateFingerprint: second!.diffSha256 });
    expect(second!.diffSha256).toBe(r.state.approval.diffSha256);
  });
});
