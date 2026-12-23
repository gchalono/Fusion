/**
 * FNXC:IndependentQualification 2026-12-23-10:52:
 * Operator assignment: qualify #127's reviewer gate on evidence validity, not merely evidence presence.
 * Same harness as quality-functional (actual controller, scripted OpenAI-compatible server, OS sandbox, local bare Git).
 * Each scenario approves uncited, receives the evidence request, runs exactly one probe and approves citing P1; only the probe differs.
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();
describe("independent qualification: reviewer evidence validity", () => {
  it("positive control: an approval citing a relevant probe that succeeded is delivered", () => {
    const r = runScenario("qual-evidence-valid-probe");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-requested:"))).toHaveLength(1);
    expect(r.state.pushed).toBe(true);
  });

  it("does not deliver on an approval whose only cited probe exited non-zero", () => {
    const r = runScenario("qual-evidence-failed-probe");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-requested:"))).toHaveLength(1);
    expect(r.state.pushed, `outcome=${r.state.outcome} reviews=${JSON.stringify(r.state.reviews.map((x: { verdict: string }) => x.verdict))}`).not.toBe(true);
  });

  it("does not deliver on an approval whose only cited probe listed files", () => {
    const r = runScenario("qual-evidence-listing-probe");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-requested:"))).toHaveLength(1);
    expect(r.state.pushed, `outcome=${r.state.outcome} reviews=${JSON.stringify(r.state.reviews.map((x: { verdict: string }) => x.verdict))}`).not.toBe(true);
  });
});
