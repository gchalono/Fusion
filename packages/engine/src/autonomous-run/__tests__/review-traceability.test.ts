/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:56:
 * Requirement traceability on the real M1 assignment (live run 51236857612 failed at planning on it).
 * The fixture is the exact execution payload the M1 workflow sends (Ledgerline SPEC.md plus the generated permitted-files list, sha256 4401470d…), so these cases exercise the inventory the live run will build.
 * They distinguish structural identifier coverage (the plan gate) from semantic coverage (the reviewer's per-requirement judgement against verbatim text).
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { planCorrectionPrompt } from "../plan-quality.js";
import {
  buildRequirementInventory, capacityFailure, citedRequirements, formatInventory, inventoryPlanningSection, normalizeObligations, planGate, requiredRequirements,
} from "../requirement-inventory.js";
import { reviewVerdictBudget } from "../review-capacity.js";
import { M1_OPERATOR_CHECKS, M1_PERMITTED_PATHS } from "./fixtures/m1-scope.js";
import { createRequirements } from "../requirement-trace.js";
import { STANDARD_CRITERIA, formatPlan, parseReview, planningPrompt, reviewPrompt, type Plan } from "../prompts.js";

const PAYLOAD = readFileSync(new URL("./fixtures/ledgerline-execution-task.md", import.meta.url), "utf8");
const inventory = buildRequirementInventory(PAYLOAD);
const required = requiredRequirements(inventory);
const S = STANDARD_CRITERIA.length;
const plan = (obligations: string[]): Plan => ({ title: "Ledgerline", summary: "", steps: ["implement"], files: ["server.js"], acceptanceCriteria: [...obligations, ...STANDARD_CRITERIA], raw: "" });
const CAPACITY = { operatorChecks: M1_OPERATOR_CHECKS, standardCriteria: STANDARD_CRITERIA, budgetTokens: reviewVerdictBudget(12000) };
const scoped = buildRequirementInventory(PAYLOAD, M1_PERMITTED_PATHS);
const gate = (obligations: string[]) => planGate(plan(obligations), true, S, scoped, CAPACITY);
const chunk = <T,>(xs: readonly T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
/** A plan that cites every required requirement in groups of `n`, stating each requirement's text. */
const groupedPlan = (n: number) => chunk(required, n).map((group) => `[${group.map((r) => r.id).join(", ")}] ${group.map((r) => r.text).join(" | ")}`);
const inspection = { fileCount: 0, isEmpty: true, languages: [], topLevel: [], manifests: [] } as never;

describe("M1 requirement inventory", () => {
  it("is the exact M1 execution payload", () => {
    expect(createHash("sha256").update(PAYLOAD).digest("hex")).toBe("4401470da685379cbc5edac784a6e5e3d17a389db5a9890f6869e982752b123c");
  });

  it("is deterministic and source-linked: every requirement keeps its verbatim text, source line and section", () => {
    expect(buildRequirementInventory(PAYLOAD)).toEqual(inventory);
    expect(inventory).toHaveLength(70);
    const lines = PAYLOAD.split("\n");
    for (const item of inventory) {
      const first = item.text.split(/\s+/).slice(0, 3).join(" ");
      expect(lines[item.line - 1]!.replace(/\s+/g, " ")).toContain(first);
    }
    expect(inventory.find((r) => r.id === "S-013")).toMatchObject({ section: "Public routes", line: 38, text: "`GET /health` returns 200 with body `{\"status\": \"ok\"}`." });
  });

  it("keeps compound requirements whole instead of splitting or truncating them", () => {
    const persistence = inventory.find((r) => r.id === "S-005")!;
    for (const clause of ["`DATA_FILE`", "Writes must be atomic", "survive a server restart", "including later modifications", "non-empty at the `DATA_FILE` path"]) expect(persistence.text).toContain(clause);
    expect(persistence.line).toBe(14);
    const summary = inventory.find((r) => r.id === "S-053")!;
    expect(summary.text).toContain("{\"totalCents\": 2500, \"count\": 2, \"byCategory\": {\"food\": 2500}}");
    expect(summary.text).toContain("Other users' expenses and expenses outside the month are excluded.");
  });

  it("preserves nesting and cross-cutting constraints stated outside list items", () => {
    const register = inventory.find((r) => r.id === "S-015")!;
    expect(register.introducer).toBe(true);
    expect(inventory.filter((r) => r.parent === "S-015").map((r) => r.id)).toEqual(["S-016", "S-017", "S-018", "S-019", "S-020"]);
    expect(inventory.filter((r) => r.introducer).map((r) => r.id)).toEqual(["S-015", "S-021", "S-033", "S-042", "S-047"]);
    expect(inventory.find((r) => r.text.startsWith("Parallel create requests must all succeed"))).toMatchObject({ section: "Concurrency", introducer: false });
    expect(inventory.find((r) => r.text.includes("This route is the summary, not an expense with id `summary`."))).toBeDefined();
    expect(inventory.find((r) => r.text.startsWith("String values are data, never code"))).toBeDefined();
    expect(inventory.find((r) => r.text.startsWith("You may create only these repository paths"))).toBeDefined();
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: the fixed 24 x 4 contract is replaced by the reviewer's verdict estimate; with the M1 scope the payload's 50 required requirements fit with room for the planner's own entries.
  it("fits the derived review capacity with the M1 scope", () => {
    expect(requiredRequirements(scoped)).toHaveLength(50);
    expect(capacityFailure(scoped, CAPACITY)).toBeUndefined();
    expect(capacityFailure(inventory, CAPACITY)).toBeUndefined();
  });
});

describe("M1 planning gate on the payload (runs 51236857612 and 51257291642; recorded plans in recorded-m1-plans.test.ts)", () => {
  it("accepts the one-criterion-per-requirement plan the old prompt asked for, which the fixed cap refused", () => {
    expect(gate(requiredRequirements(scoped).map((r) => `[${r.id}] ${r.text}`))).toEqual([]);
  });

  it("completes a plan that omits requirements, cites unknown ones or cites none, and records the traceability", () => {
    const obligations = groupedPlan(4);
    for (const variant of [obligations.slice(0, -1), [...obligations, "[S-099, S-000] invented requirement"], ["All requirements of the specification are met", ...obligations], groupedPlan(9)]) {
      expect(gate(variant)).toEqual([]);
      const records = createRequirements(M1_OPERATOR_CHECKS, normalizeObligations(scoped, variant).obligations, scoped);
      const covered = new Set(records.flatMap((r) => r.covers ?? []));
      for (const r of requiredRequirements(scoped)) expect(covered.has(r.id)).toBe(true);
    }
  });

  it("needs no citation for an introducer: its nested requirements cover it", () => {
    const obligations = groupedPlan(4);
    expect(obligations.join(" ")).not.toMatch(/\bS-015\b/);
    expect(normalizeObligations(inventory, obligations).obligations).toEqual(obligations);
  });

  it("shows the inventory to the planner before the first plan and again in the correction", () => {
    const first = planningPrompt(PAYLOAD, inspection, undefined, scoped);
    const correction = planCorrectionPrompt(["any problem"], PAYLOAD, undefined, inventoryPlanningSection(scoped));
    for (const prompt of [first, correction]) {
      expect(prompt).toContain(formatInventory(scoped));
      expect(prompt).toMatch(/Begin each acceptanceCriteria entry with the identifiers of the requirements it covers/);
      expect(prompt).toMatch(/Any requirement you do not cite is added by the controller/);
    }
  });

  it("leaves a single-requirement assignment untraced: no inventory section, uncited obligations accepted", () => {
    const one = buildRequirementInventory("Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.");
    expect(one).toHaveLength(1);
    expect(planningPrompt("Add subtract", inspection, undefined, one)).not.toContain("<requirements>");
    expect(planGate(plan(["subtract works"]), true, S, one, CAPACITY)).toEqual([]);
  });
});

describe("structural coverage is not semantic coverage", () => {
  it("a plan citing every identifier with empty wording passes the structural gate; it is not evidence that meaning is preserved", () => {
    const hollow = chunk(required, 4).map((group) => `[${group.map((r) => r.id).join(", ")}] handled`);
    expect(gate(hollow)).toEqual([]);
    for (const obligation of hollow) expect(citedRequirements(obligation).length).toBeGreaterThan(0);
  });

  it("the reviewer and coder therefore see every cited requirement verbatim, not only the planner's wording", () => {
    const hollow = chunk(required, 4).map((group) => `[${group.map((r) => r.id).join(", ")}] handled`);
    const traced = { ...plan(hollow), requirementInventory: inventory };
    expect(formatPlan(traced)).toContain(formatInventory(inventory));
    const prompt = reviewPrompt(PAYLOAD, traced, "diff", "verification");
    expect(prompt).toContain(inventory.find((r) => r.id === "S-005")!.text);
    expect(prompt).toMatch(/Judge EACH cited requirement against its verbatim text/);
    expect(reviewPrompt("t", plan(["a"]), "d", "v")).not.toMatch(/Judge EACH cited requirement/);
  });
});

describe("reviewers evaluate every requirement within a grouped obligation", () => {
  const criteria = ["OP check", "[S-016, S-017, S-018] register outcomes", "[S-013] health", "untraced planner criterion"];
  const verdict = (entries: object[], kind = "approve") => "```json\n" + JSON.stringify({ verdict: kind, summary: "s", criteria: entries, findings: [] }) + "\n```";
  const ok = (id: number, extra: object = {}) => ({ id, met: true, evidence: "test X", ...extra });

  it("counts a grouped criterion met only when every cited requirement is marked met", () => {
    const all = parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true, "S-018": true } }), ok(3), ok(4)]), criteria);
    expect(all.malformed).toBeUndefined();
    expect(all.verdict).toBe("approve");
    expect(all.criteria.every((c) => c.met)).toBe(true);
  });

  it("refuses an approval whose grouped criterion omits or fails a cited requirement, naming it", () => {
    for (const requirements of [undefined, { "S-016": true, "S-017": true }, { "S-016": true, "S-017": false, "S-018": true }, { "S-016": true, "S-017": "yes", "S-018": true }]) {
      const v = parseReview(verdict([ok(1), ok(2, requirements ? { requirements } : {}), ok(3), ok(4)]), criteria);
      expect(v.criteria.find((c) => c.id === 2)!.met).toBe(false);
      expect(v.malformed?.join(" ")).toMatch(/criterion 2 cites requirements S-016, S-017, S-018 but "requirements" does not mark S-01[678]/);
    }
  });

  it("in a revision, an unconfirmed cited requirement keeps the criterion unmet and reaches the coder with its identifier", () => {
    const v = parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true } }), ok(3), ok(4)], "revise"), criteria);
    expect(v.malformed).toBeUndefined();
    expect(v.criteria.find((c) => c.id === 2)).toMatchObject({ met: false });
    expect(v.criteria.find((c) => c.id === 2)!.evidence).toContain("S-018 not individually marked met");
  });

  it("leaves single-requirement and untraced criteria judged as before", () => {
    const v = parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true, "S-018": true } }), ok(3), ok(4)]), criteria);
    expect(v.criteria.find((c) => c.id === 3)!.met).toBe(true);
    expect(v.criteria.find((c) => c.id === 4)!.met).toBe(true);
    // The single citation's explicit confirmation is accepted as well.
    expect(parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true, "S-018": true } }), ok(3, { requirements: { "S-013": true } }), ok(4)]), criteria).verdict).toBe("approve");
  });

  it("refuses an approval whose single-citation criterion is met while its own map marks the requirement unmet", () => {
    for (const single of [{ "S-013": false }, { "S-013": "yes" }]) {
      const v = parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true, "S-018": true } }), ok(3, { requirements: single }), ok(4)]), criteria);
      expect(v.verdict).toBe("revise");
      expect(v.criteria.find((c) => c.id === 3)!.met).toBe(false);
      expect(v.malformed?.join(" ")).toMatch(/criterion 3 cites requirements S-013 but "requirements" does not mark S-013 met/);
    }
    // In a revision the same contradiction keeps the criterion unmet for the coder, without making the verdict malformed.
    const revision = parseReview(verdict([ok(1), ok(2, { requirements: { "S-016": true, "S-017": true, "S-018": true } }), ok(3, { requirements: { "S-013": false } }), ok(4)], "revise"), criteria);
    expect(revision.malformed).toBeUndefined();
    expect(revision.criteria.find((c) => c.id === 3)).toMatchObject({ met: false });
  });
});
