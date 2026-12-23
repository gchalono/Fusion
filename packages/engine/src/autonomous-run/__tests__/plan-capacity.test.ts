/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:50:
 * Regression controls for the planning contract (Claude-2 audit of live M1 run 51236857612).
 * The coverage oracle in fixtures/plan-capacity.ts is Claude-2's and is unchanged; it is independent of the production gate.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-03:56:
 * Ported onto the requirement-traceability remedy. Each documented "current gap" (silent omission, broad merging, section-level obligations, punctuation near-duplicates, a correction that drops requirements, a prompt that hides the limit, a correction without the count) is now a refusal or an explicit capacity outcome.
 * The gate under test is planGate: the exact function the pipeline applies to the first and the corrected plan, with the inventory the pipeline builds from the assignment text.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49:
 * Claude-2 review nit (DealSpec#23): the oracle's default over-broad threshold (3) differs from the production grouping limit (MAX_REQUIREMENTS_PER_OBLIGATION, 4).
 * The oracle itself stays byte-identical to PR #112; every comparison of the oracle with the production gate passes the production limit explicitly (PROD), and a boundary case pins that both agree at 4 and at 5.
 */
import { describe, expect, it } from "vitest";
import { MAX_REQUIREMENTS_PER_OBLIGATION, planCorrectionPrompt } from "../plan-quality.js";
import { createRequirements } from "../requirement-trace.js";
import { buildRequirementInventory, capacityFailure, inventoryPlanningSection, planGate } from "../requirement-inventory.js";
import { PLANNER_SYSTEM_PROMPT, STANDARD_CRITERIA, parsePlan } from "../prompts.js";
import { atomicSpec, complete, coverage, oneObligationPerRequirement, planWith, specText, type SpecRequirement } from "./fixtures/plan-capacity.js";

const S = STANDARD_CRITERIA.length;
const inventoryOf = (spec: readonly SpecRequirement[]) => buildRequirementInventory(specText(spec));
const gateFor = (spec: readonly SpecRequirement[]) => (obligations: readonly string[]) => planGate(planWith(obligations), true, S, inventoryOf(spec));
/** Cite the inventory identifier of every witness an obligation names (bullet n of specText is S-n). */
const cite = (obligation: string) => `[${[...new Set(obligation.match(/\bW\d{3}\b/g) ?? [])].map((w) => `S-${w.slice(1)}`).join(", ")}] ${obligation}`;
const PROD = MAX_REQUIREMENTS_PER_OBLIGATION;
const CAP = /at most 24 are allowed \(the limit applies only to acceptanceCriteria; steps are not limited/;

describe("planning capacity: oracle self-checks", () => {
  it("the oracle accepts one witnessed obligation per requirement and flags every loss pattern", () => {
    const spec = atomicSpec(30);
    expect(complete(coverage(spec, oneObligationPerRequirement(spec)))).toBe(true);
    expect(coverage(spec, oneObligationPerRequirement(spec).slice(0, 24)).missing).toHaveLength(6);
    expect(coverage(spec, ["All routes behave as specified"]).unverifiable).toHaveLength(1);
    expect(coverage(spec, [spec.map((r) => r.witness).join(" ")]).overBroad).toHaveLength(1);
  });

  it("the inventory assigns one stable identifier per specification bullet, in order", () => {
    const inventory = inventoryOf(atomicSpec(30));
    expect(inventory.map((r) => r.id)).toEqual(atomicSpec(30).map((_, i) => `S-${String(i + 1).padStart(3, "0")}`));
    expect(inventory.map((r) => r.text)).toEqual(atomicSpec(30).map((r) => r.text));
    expect(buildRequirementInventory(specText(atomicSpec(30)))).toEqual(inventory);
  });
});

describe("planning capacity: complete and valid plans", () => {
  it("a complete cited plan within the representation limit passes the gate and the oracle", () => {
    const spec = atomicSpec(20);
    const obligations = oneObligationPerRequirement(spec).map(cite);
    expect(gateFor(spec)(obligations)).toEqual([]);
    expect(complete(coverage(spec, obligations, PROD))).toBe(true);
    const records = createRequirements(["OP check"], obligations, inventoryOf(spec));
    expect(records).toHaveLength(21);
    expect(records[1]!.covers).toEqual(["S-001"]);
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
    const obligations = oneObligationPerRequirement(spec).map(cite);
    expect(complete(coverage(spec, obligations, PROD))).toBe(true);
    expect(gateFor(spec)(obligations).join(" ")).toMatch(CAP);
    expect(() => createRequirements(["OP check"], obligations, inventoryOf(spec))).toThrow(/24-item/);
  });

  it("converted gap (P1): the first planner prompt states the limit and the grouping rule, and no longer demands one criterion per requirement", () => {
    expect(PLANNER_SYSTEM_PROMPT).not.toMatch(/one specific, verifiable criterion per operator requirement/);
    expect(PLANNER_SYSTEM_PROMPT).toMatch(/at most 24/);
    expect(PLANNER_SYSTEM_PROMPT).toMatch(/do not drop or soften any/);
  });

  it("converted gap (P1): the correction reports how many obligations were returned and keeps full retention", () => {
    const spec = atomicSpec(49);
    const issues = gateFor(spec)(oneObligationPerRequirement(spec).map(cite));
    const prompt = planCorrectionPrompt(issues, specText(spec), undefined, inventoryPlanningSection(inventoryOf(spec)));
    expect(prompt).toMatch(CAP);
    expect(prompt).toMatch(/Keep all of the operator's requirements/);
    expect(prompt).toMatch(/\b49\b/);
    expect(prompt).toContain("S-049");
  });
});

describe("planning capacity: superficially compliant plans (converted P3 gaps)", () => {
  it("converted gap: a 24-obligation plan that silently omits requirements is refused, naming each missing requirement", () => {
    const spec = atomicSpec(49);
    const cited = oneObligationPerRequirement(spec).slice(0, 24).map(cite);
    const issues = gateFor(spec)(cited).join(" ");
    expect(coverage(spec, cited).missing).toHaveLength(25);
    expect(issues).toMatch(/25 requirement\(s\) are not cited/);
    for (let n = 25; n <= 49; n++) expect(issues).toContain(`S-0${n}`);
    // The same omission without identifiers is refused for citing nothing, and every requirement is reported uncovered.
    const uncited = gateFor(spec)(oneObligationPerRequirement(spec).slice(0, 24));
    expect(uncited.filter((x) => /cites no requirement identifier/.test(x))).toHaveLength(24);
    expect(uncited.join(" ")).toMatch(/49 requirement\(s\) are not cited/);
  });

  it("converted gap: merging more than the supported number of requirements into one obligation is refused; merges within the bound are attributed per requirement by the reviewer", () => {
    const spec = atomicSpec(49);
    const broad = Array.from({ length: 10 }, (_, i) => cite(spec.filter((_, j) => j % 10 === i).map((r) => r.witness).join(", ") + " are implemented"));
    expect(coverage(spec, broad, PROD).missing).toEqual([]);
    // 49 requirements in 10 merges: nine of 5 (over the limit) and one of 4.
    expect(coverage(spec, broad, PROD).overBroad).toHaveLength(9);
    expect(gateFor(spec)(broad).join(" ")).toMatch(new RegExp(`groups 5 requirements .*at most ${MAX_REQUIREMENTS_PER_OBLIGATION}`));
    // 24 merged obligations of 2-3 requirements fit the bound; review-traceability.test.ts pins that the reviewer must then mark each cited requirement.
    const merged = Array.from({ length: 24 }, (_, i) => cite(spec.filter((_, j) => j % 24 === i).map((r) => r.witness).join(", ") + " are implemented"));
    expect(gateFor(spec)(merged)).toEqual([]);
    expect(complete(coverage(spec, merged, PROD))).toBe(true);
  });

  it("converted gap: section-level obligations that cite no requirement identifier are refused", () => {
    const spec = atomicSpec(49);
    const sections = ["Application and runtime", "General HTTP behavior", "Public routes", "Accounts and authentication", "Expenses: create", "Expenses: list", "Expenses: read/update/delete", "Monthly summary", "Concurrency"]
      .map((s) => `All ${s} requirements of the specification are met`);
    const issues = gateFor(spec)(sections);
    expect(coverage(spec, sections).missing).toHaveLength(49);
    expect(issues.filter((x) => /cites no requirement identifier/.test(x))).toHaveLength(sections.length);
    expect(issues.join(" ")).toMatch(/49 requirement\(s\) are not cited/);
  });

  it("converted gap: near-duplicates differing only in punctuation are detected", () => {
    const spec = atomicSpec(1);
    expect(gateFor(spec)(["W001 returns 200", "W001 returns 200."])).toContain("acceptanceCriteria entries must be distinct, not duplicates");
    expect(gateFor(spec)(["W001 returns 200", " w001 RETURNS 200 "])).toContain("acceptanceCriteria entries must be distinct, not duplicates");
  });
});

describe("planning capacity: the oracle and the gate agree at the production grouping limit", () => {
  it("obligations of exactly MAX_REQUIREMENTS_PER_OBLIGATION requirements pass both; one more is refused by both", () => {
    const spec = atomicSpec(PROD * 6 + 1);
    const groups = (size: number) => Array.from({ length: Math.ceil(spec.length / size) }, (_, i) => cite(spec.slice(i * size, i * size + size).map((r) => r.witness).join(", ") + " each verified by its own test"));
    const atLimit = groups(PROD);
    expect(complete(coverage(spec, atLimit, PROD))).toBe(true);
    expect(gateFor(spec)(atLimit)).toEqual([]);
    const overLimit = groups(PROD + 1);
    expect(coverage(spec, overLimit, PROD).overBroad.length).toBeGreaterThan(0);
    expect(gateFor(spec)(overLimit).join(" ")).toMatch(new RegExp(`groups ${PROD + 1} requirements .*at most ${PROD}`));
  });
});

describe("planning capacity: corrections that trade one defect for another", () => {
  it("a correction that fixes the count but introduces a duplicate is still refused", () => {
    const spec = atomicSpec(30);
    const all = oneObligationPerRequirement(spec).map(cite);
    expect(gateFor(spec)(all).join(" ")).toMatch(CAP);
    expect(gateFor(spec)([...all.slice(0, 23), all[0]!])).toContain("acceptanceCriteria entries must be distinct, not duplicates");
  });

  it("converted gap: a correction that fixes the count by dropping requirements is refused", () => {
    const spec = atomicSpec(30);
    const corrected = oneObligationPerRequirement(spec).slice(0, 24).map(cite);
    expect(coverage(spec, corrected).missing).toEqual(["R-025", "R-026", "R-027", "R-028", "R-029", "R-030"]);
    expect(gateFor(spec)(corrected).join(" ")).toMatch(/6 requirement\(s\) are not cited by any acceptanceCriteria entry: S-025 .*S-030/);
    expect(() => createRequirements(["OP check"], corrected, inventoryOf(spec))).toThrow(/do not trace/);
  });
});

describe("planning capacity: specifications beyond supported capacity", () => {
  it("49 atomic requirements are representable: a cited plan of 17 obligations of 3 passes both the gate and the oracle", () => {
    const spec = atomicSpec(49);
    const full = oneObligationPerRequirement(spec).map(cite);
    expect(complete(coverage(spec, full, 1))).toBe(true);
    expect(gateFor(spec)(full).join(" ")).toMatch(CAP);
    const grouped = Array.from({ length: 17 }, (_, i) => cite(spec.slice(i * 3, i * 3 + 3).map((r) => r.witness).join(", ") + " each verified by its own test"));
    expect(complete(coverage(spec, grouped, PROD))).toBe(true);
    expect(gateFor(spec)(grouped)).toEqual([]);
  });

  it("a specification beyond 24 obligations of the supported grouping fails explicitly before planning, instead of being compressed", () => {
    expect(capacityFailure(inventoryOf(atomicSpec(24 * MAX_REQUIREMENTS_PER_OBLIGATION)))).toBeUndefined();
    expect(capacityFailure(inventoryOf(atomicSpec(24 * MAX_REQUIREMENTS_PER_OBLIGATION + 1)))).toMatch(/exceeds supported planning capacity: 97 requirements need at least 25 acceptance criteria/);
  });
});
