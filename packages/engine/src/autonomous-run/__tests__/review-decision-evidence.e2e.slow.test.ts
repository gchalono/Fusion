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
interface DecisionEntry { round: number; pass: string; candidateFingerprint?: string; outcome?: string; criteria: Decision[] }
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
});
