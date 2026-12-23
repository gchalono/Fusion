/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:50:
 * Regression controls for the planning contract (Claude-2 audit of live M1 run 51236857612).
 * "Current gap" cases record what the production gate accepts today although the independent oracle shows requirement loss.
 * A planning fix is expected to turn them into refusals; whoever changes that behavior updates these cases in the same change, with the oracle unchanged.
 */
import { describe, expect, it } from "vitest";
import { planCorrectionPrompt, planDiagnostics } from "../plan-quality.js";
import { createRequirements } from "../requirement-trace.js";
import { PLANNER_SYSTEM_PROMPT, STANDARD_CRITERIA, parsePlan } from "../prompts.js";
import { atomicSpec, complete, coverage, oneObligationPerRequirement, planWith } from "./fixtures/plan-capacity.js";

const S = STANDARD_CRITERIA.length;
const gate = (obligations: readonly string[]) => planDiagnostics(planWith(obligations), true, S);
const CAP = /24 distinct/;

describe("planning capacity: oracle self-checks", () => {
  it("the oracle accepts one witnessed obligation per requirement and flags every loss pattern", () => {
    const spec = atomicSpec(30);
    expect(complete(coverage(spec, oneObligationPerRequirement(spec)))).toBe(true);
    expect(coverage(spec, oneObligationPerRequirement(spec).slice(0, 24)).missing).toHaveLength(6);
    expect(coverage(spec, ["All routes behave as specified"]).unverifiable).toHaveLength(1);
    expect(coverage(spec, [spec.map((r) => r.witness).join(" ")]).overBroad).toHaveLength(1);
  });
});

describe("planning capacity: complete and valid plans", () => {
  it("a complete plan within the representation limit passes the gate and the oracle", () => {
    const spec = atomicSpec(20);
    const obligations = oneObligationPerRequirement(spec);
    expect(gate(obligations)).toEqual([]);
    expect(complete(coverage(spec, obligations))).toBe(true);
    expect(createRequirements(["OP check"], obligations)).toHaveLength(21);
  });

  it("parsePlan keeps every planner obligation ahead of the standard criteria (the gate's slice removes only the standard ones)", () => {
    const spec = atomicSpec(5);
    const parsed = parsePlan("```json\n" + JSON.stringify({ title: "t", steps: ["s"], files: ["f"], acceptanceCriteria: oneObligationPerRequirement(spec) }) + "\n```", "task");
    expect(parsed.acceptanceCriteria.slice(0, -S)).toEqual(oneObligationPerRequirement(spec));
  });
});

describe("planning capacity: plans exceeding the representation limit", () => {
  it("a complete one-per-requirement plan for a 25+ requirement specification is refused by both enforcement points", () => {
    const spec = atomicSpec(25);
    const obligations = oneObligationPerRequirement(spec);
    expect(complete(coverage(spec, obligations))).toBe(true);
    expect(gate(obligations).join(" ")).toMatch(CAP);
    expect(() => createRequirements(["OP check"], obligations)).toThrow(/24-item/);
  });

  it("current gap (P1): the first planner prompt demands one criterion per requirement and never states the limit", () => {
    expect(PLANNER_SYSTEM_PROMPT).toMatch(/one specific, verifiable criterion per operator requirement/);
    expect(PLANNER_SYSTEM_PROMPT).toMatch(/Do not drop or soften any requirement/);
    expect(PLANNER_SYSTEM_PROMPT).not.toMatch(/24/);
  });

  it("current gap (P1): for a specification that genuinely needs more than 24 obligations the correction demands both the limit and full retention", () => {
    const spec = atomicSpec(49);
    const issues = gate(oneObligationPerRequirement(spec));
    const prompt = planCorrectionPrompt(issues, "spec");
    expect(prompt).toMatch(CAP);
    expect(prompt).toMatch(/Keep all of the operator's requirements/);
    // The feedback does not tell the planner how many obligations it returned.
    expect(prompt).not.toMatch(/\b49\b/);
  });
});

describe("planning capacity: superficially compliant plans (current gaps, P3)", () => {
  it("current gap: a 24-obligation plan that silently omits requirements passes the gate", () => {
    const spec = atomicSpec(49);
    const obligations = oneObligationPerRequirement(spec).slice(0, 24);
    expect(gate(obligations)).toEqual([]);
    expect(coverage(spec, obligations).missing).toHaveLength(25);
  });

  it("current gap: merging requirements into 24 broad obligations passes the gate", () => {
    const spec = atomicSpec(49);
    const merged = Array.from({ length: 24 }, (_, i) => spec.filter((_, j) => j % 24 === i).map((r) => r.witness).join(", ") + " are implemented");
    expect(gate(merged)).toEqual([]);
    const c = coverage(spec, merged, 1);
    expect(c.missing).toEqual([]);
    expect(c.overBroad.length).toBeGreaterThan(0);
  });

  it("current gap: hierarchical section-level obligations conceal every missing requirement", () => {
    const spec = atomicSpec(49);
    const sections = ["Application and runtime", "General HTTP behavior", "Public routes", "Accounts and authentication", "Expenses: create", "Expenses: list", "Expenses: read/update/delete", "Monthly summary", "Concurrency"]
      .map((s) => `All ${s} requirements of the specification are met`);
    expect(gate(sections)).toEqual([]);
    const c = coverage(spec, sections);
    expect(c.missing).toHaveLength(49);
    expect(c.unverifiable).toHaveLength(sections.length);
  });

  it("current gap: near-duplicates differing only in punctuation are not detected", () => {
    expect(gate(["W001 returns 200", "W001 returns 200."])).toEqual([]);
    expect(gate(["W001 returns 200", " w001 RETURNS 200 "])).toContain("review obligations must be distinct, not duplicates");
  });
});

describe("planning capacity: corrections that trade one defect for another", () => {
  it("a correction that fixes the count but introduces a duplicate is still refused", () => {
    const spec = atomicSpec(30);
    expect(gate(oneObligationPerRequirement(spec)).join(" ")).toMatch(CAP);
    const corrected = [...oneObligationPerRequirement(spec).slice(0, 23), oneObligationPerRequirement(spec)[0]!];
    expect(gate(corrected)).toContain("review obligations must be distinct, not duplicates");
  });

  it("current gap: a correction that fixes the count by dropping requirements is accepted", () => {
    const spec = atomicSpec(30);
    const corrected = oneObligationPerRequirement(spec).slice(0, 24);
    expect(gate(corrected)).toEqual([]);
    expect(coverage(spec, corrected).missing).toEqual(["R-025", "R-026", "R-027", "R-028", "R-029", "R-030"]);
  });
});

describe("planning capacity: specifications beyond supported capacity", () => {
  it("no plan for 49 atomic requirements is both oracle-complete and accepted: an explicit capacity outcome is needed, not more compression", () => {
    const spec = atomicSpec(49);
    // Complete at the oracle's tightest attribution (<=1 requirement per obligation) needs >= 49 obligations.
    const full = oneObligationPerRequirement(spec);
    expect(complete(coverage(spec, full, 1))).toBe(true);
    expect(gate(full).join(" ")).toMatch(CAP);
    // With the default attribution (<=3 per obligation) the minimum is 17; such a plan fits, so the oracle threshold, not the cap, decides.
    const grouped = Array.from({ length: 17 }, (_, i) => spec.slice(i * 3, i * 3 + 3).map((r) => r.witness).join(", ") + " each verified by its own test");
    expect(complete(coverage(spec, grouped))).toBe(true);
    expect(gate(grouped)).toEqual([]);
  });
});
