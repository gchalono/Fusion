/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:50:
 * Regression controls for the planning contract (Claude-2 audit of live M1 run 51236857612).
 * The coverage oracle in fixtures/plan-capacity.ts is Claude-2's and is unchanged; it is independent of the production gate.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54:
 * Rewritten for the derived-capacity planning contract (M1 live run 51257291642 remediation). The invariant the oracle guards is unchanged: no requirement may be silently lost, compressed away or left unverifiable.
 * What changed is who restores it: the controller completes coverage deterministically (normalizeObligations), so a plan that omits, merges broadly or cites nothing is no longer refused; it is completed, and the oracle checks the completed obligation set (every witness named by some obligation).
 * Grouping breadth is no longer a correctness property: the reviewer judges every cited requirement individually (parseReview), so the oracle's over-broad measure is not applied to the production output.
 * The only remaining refusals are capacity ones, derived from the reviewer's verdict estimate (review-capacity.ts), and structural ones.
 */
import { describe, expect, it } from "vitest";
import { createRequirements } from "../requirement-trace.js";
import { buildRequirementInventory, capacityFailure, normalizeObligations, planGate } from "../requirement-inventory.js";
import { PLANNER_SYSTEM_PROMPT, STANDARD_CRITERIA, parsePlan } from "../prompts.js";
import { reviewVerdictBudget } from "../review-capacity.js";
import { atomicSpec, coverage, oneObligationPerRequirement, planWith, specText, type SpecRequirement } from "./fixtures/plan-capacity.js";

const S = STANDARD_CRITERIA.length;
const CAPACITY = { operatorChecks: ["OP check"], standardCriteria: STANDARD_CRITERIA, budgetTokens: reviewVerdictBudget(12000) };
const inventoryOf = (spec: readonly SpecRequirement[]) => buildRequirementInventory(specText(spec));
const gateFor = (spec: readonly SpecRequirement[]) => (obligations: readonly string[]) => planGate(planWith(obligations), true, S, inventoryOf(spec), CAPACITY);
const completed = (spec: readonly SpecRequirement[], obligations: readonly string[]) => normalizeObligations(inventoryOf(spec), obligations).obligations;
/** Cite the inventory identifier of every witness an obligation names (bullet n of specText is S-n). */
const cite = (obligation: string) => `[${[...new Set(obligation.match(/\bW\d{3}\b/g) ?? [])].map((w) => `S-${w.slice(1)}`).join(", ")}] ${obligation}`;
/** The oracle's loss measures on the completed set: nothing missing, nothing unverifiable. */
const lossless = (spec: readonly SpecRequirement[], obligations: readonly string[]) => {
  const c = coverage(spec, completed(spec, obligations), Number.MAX_SAFE_INTEGER);
  return { missing: c.missing, unverifiable: c.unverifiable.filter((o) => !/\[S-\d{3}/.test(o)) };
};

describe("planning capacity: oracle self-checks", () => {
  it("the oracle accepts one witnessed obligation per requirement and flags every loss pattern", () => {
    const spec = atomicSpec(30);
    expect(coverage(spec, oneObligationPerRequirement(spec)).missing).toEqual([]);
    expect(coverage(spec, oneObligationPerRequirement(spec).slice(0, 24)).missing).toHaveLength(6);
    expect(coverage(spec, ["All routes behave as specified"]).unverifiable).toHaveLength(1);
    expect(coverage(spec, [spec.map((r) => r.witness).join(" ")]).overBroad).toHaveLength(1);
  });

  it("the inventory assigns one stable identifier per specification bullet, in order", () => {
    const inventory = inventoryOf(atomicSpec(30));
    expect(inventory.map((r) => r.id)).toEqual(atomicSpec(30).map((_, i) => `S-${String(i + 1).padStart(3, "0")}`));
    expect(inventory.map((r) => r.text)).toEqual(atomicSpec(30).map((r) => r.text));
  });
});

describe("planning capacity: loss patterns are completed by the controller, never accepted lossy and never refused for bookkeeping", () => {
  const spec = atomicSpec(49);
  const cases: Array<[string, string[]]> = [
    ["a complete one-per-requirement plan (49 entries, beyond the old cap of 24)", oneObligationPerRequirement(spec).map(cite)],
    ["a plan that silently omits 25 requirements", oneObligationPerRequirement(spec).slice(0, 24).map(cite)],
    ["the same omission citing nothing", oneObligationPerRequirement(spec).slice(0, 24)],
    ["broad merges of 5 requirements per entry", Array.from({ length: 10 }, (_, i) => cite(spec.filter((_, j) => j % 10 === i).map((r) => r.witness).join(", ") + " are implemented"))],
    ["section-level obligations that cite nothing", ["Application and runtime", "General HTTP behavior", "Public routes"].map((s) => `All ${s} requirements of the specification are met`)],
    ["a correction that drops requirements to fit", oneObligationPerRequirement(spec).slice(0, 17).map(cite)],
  ];
  it.each(cases)("%s: accepted, and the completed set names every requirement", (_name, obligations) => {
    expect(gateFor(spec)(obligations)).toEqual([]);
    expect(lossless(spec, obligations).missing).toEqual([]);
    expect(() => createRequirements(["OP check"], completed(spec, obligations), inventoryOf(spec))).not.toThrow();
  });

  it("repeated entries (case, whitespace or punctuation only) are merged once; distinct comparisons are kept", () => {
    const one = atomicSpec(2);
    expect(completed(one, ["[S-001] W001 returns 200", "[S-001] w001 RETURNS 200.", "[S-002] W002 returns 200"])).toEqual(["[S-001] W001 returns 200", "[S-002] W002 returns 200"]);
    expect(completed(one, ["[S-001] amountCents < 0 is refused", "[S-001] amountCents > 0 is accepted", "[S-002] W002"])).toHaveLength(3);
  });

  it("an unknown identifier is removed from the entry that cites it, and the requirement it displaced is still covered", () => {
    const two = atomicSpec(2);
    const { obligations, notes } = normalizeObligations(inventoryOf(two), ["[S-001, S-099] W001 returns 200"]);
    expect(obligations[0]).toBe("[S-001] W001 returns 200");
    expect(obligations[1]).toMatch(/^\[S-002\] Assignment \(controller-added/);
    expect(notes.join(" ")).toMatch(/removed unknown requirement identifier\(s\) S-099/);
  });

  it("the planner prompt no longer demands one criterion per requirement and names no fixed entry limit", () => {
    expect(PLANNER_SYSTEM_PROMPT).not.toMatch(/one specific, verifiable criterion per operator requirement/);
    expect(PLANNER_SYSTEM_PROMPT).not.toMatch(/at most 24/);
    expect(PLANNER_SYSTEM_PROMPT).toMatch(/do not drop or soften any/);
  });

  it("parsePlan keeps every planner obligation ahead of the standard criteria (the gate's slice removes only the standard ones)", () => {
    const five = atomicSpec(5);
    const parsed = parsePlan("```json\n" + JSON.stringify({ title: "t", steps: ["s"], files: ["f"], acceptanceCriteria: oneObligationPerRequirement(five) }) + "\n```", "task");
    expect(parsed.acceptanceCriteria.slice(0, -S)).toEqual(oneObligationPerRequirement(five));
  });
});

describe("planning capacity: derived from the reviewer's verdict budget", () => {
  it("a plan whose verdict would exceed the budget is refused with a correction, not truncated or compressed", () => {
    const spec = atomicSpec(49);
    // Every requirement restated in three uncited variants: each adds a judgement of its own.
    const bloated = spec.flatMap((r) => [0, 1, 2].map((k) => `${r.witness} variant ${k}: GET /r/${r.id.slice(2)} is verified`));
    const issues = gateFor(spec)(bloated);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/could not return its verdict .* within its output limit/);
    expect(issues[0]).toMatch(/147 entries cite no identifier/);
  });

  it("the budget follows the run's output cap: the same plan fits a larger cap", () => {
    const spec = atomicSpec(49);
    const bloated = spec.flatMap((r) => [0, 1, 2].map((k) => `${r.witness} variant ${k}: GET /r/${r.id.slice(2)} is verified`));
    expect(planGate(planWith(bloated), true, S, inventoryOf(spec), { ...CAPACITY, budgetTokens: reviewVerdictBudget(48000) })).toEqual([]);
  });

  it("a specification beyond review capacity fails explicitly before planning; one within it does not", () => {
    expect(capacityFailure(inventoryOf(atomicSpec(97)), CAPACITY)).toBeUndefined();
    const huge = capacityFailure(inventoryOf(atomicSpec(400)), CAPACITY);
    expect(huge).toMatch(/^specification exceeds supported review capacity: judging its 400 requirements needs an estimated \d+ verdict tokens even with each cited once, but the reviewer's verdict budget is 6000/);
  });
});
