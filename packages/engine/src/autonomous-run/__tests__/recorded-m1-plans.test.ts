/**
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49:
 * Operator directive: convert the actual failed planner outputs of M1 live run 51236857612 (33 acceptance criteria, then 32 after the correction) into regression fixtures, and verify that the successor never confuses criteria with implementation steps.
 * fixtures/m1-recorded-plans.json holds the two recorded response contents verbatim (model output only; the recording never holds headers or keys), with the SHA-256 of the exchanges file named in the run's M1 receipt.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54:
 * Operator directive after M1 live run 51257291642: reuse both failed M1 model exchanges as regression fixtures and show the successor addresses both planning failures through the production planning path.
 * fixtures/m1-recorded-plans-2.json holds that run's two planner contents (20 criteria with 3 over-grouped entries and 3 uncited requirements; then 26 criteria, refused at the cap of 24).
 * Under the successor every one of the four recorded plans is accepted as it stands: nothing in them exceeds the reviewer's derived capacity, and the bookkeeping they got wrong (citations, grouping, repeats) is the controller's.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planCorrectionPrompt } from "../plan-quality.js";
import { STANDARD_CRITERIA, parsePlan } from "../prompts.js";
import { reviewVerdictBudget, reviewVerdictTokens } from "../review-capacity.js";
import { createRequirements } from "../requirement-trace.js";
import { buildRequirementInventory, citedRequirements, inventoryPlanningSection, normalizeObligations, planGate, requiredRequirements, requirementText } from "../requirement-inventory.js";
import { M1_OPERATOR_CHECKS, M1_PERMITTED_PATHS } from "./fixtures/m1-scope.js";

interface RecordedResponse { label: "original" | "corrected"; exchangeIndex: number; finishReason: string; contentSha256: string; content: string }
interface Recording { source: { runId: string; exchangesSha256: string }; responses: RecordedResponse[] }
const FIXTURES = join(__dirname, "fixtures");
const load = (file: string) => JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Recording;
const RUNS = { "51236857612": load("m1-recorded-plans.json"), "51257291642": load("m1-recorded-plans-2.json") };
const PAYLOAD = readFileSync(join(FIXTURES, "ledgerline-execution-task.md"), "utf8");
const INVENTORY = buildRequirementInventory(PAYLOAD, M1_PERMITTED_PATHS);
const S = STANDARD_CRITERIA.length;
const CAPACITY = { operatorChecks: M1_OPERATOR_CHECKS, standardCriteria: STANDARD_CRITERIA, budgetTokens: reviewVerdictBudget(12000) };
const plans = Object.entries(RUNS).flatMap(([run, rec]) => rec.responses.map((r) => ({ run, label: r.label, plan: parsePlan(r.content, PAYLOAD) })));
const plannerOf = (plan: ReturnType<typeof parsePlan>) => plan.acceptanceCriteria.slice(0, -S);

describe("recorded M1 planner outputs (runs 51236857612 and 51257291642)", () => {
  it("are the verbatim recorded contents of each run's exchanges file", () => {
    expect(RUNS["51236857612"].source).toMatchObject({ runId: "20261223-033812-ledgerline-milestone-1-a-9979", exchangesSha256: "e78125814574fc327b454d202a5b0d7980f620a7faccfd3c8c8ada525dbc3038" });
    expect(RUNS["51257291642"].source).toMatchObject({ runId: "20261223-054631-ledgerline-milestone-1-a-6891", exchangesSha256: "a4bdb56ce770b76357e89157e535a60e9b84b2346898bfaba7539d0bc349e81f" });
    for (const rec of Object.values(RUNS)) for (const r of rec.responses) {
      expect(createHash("sha256").update(r.content).digest("hex")).toBe(r.contentSha256);
      expect(r.finishReason).toBe("stop");
    }
    expect(RUNS["51236857612"].responses.map((r) => r.exchangeIndex)).toEqual([2, 3]);
    expect(RUNS["51257291642"].responses.map((r) => r.exchangeIndex)).toEqual([2, 4]);
  });

  it("parse to the recorded shapes: 33/7 and 32/24 (criteria/steps), then 20 and 26 criteria", () => {
    expect(plans.map((p) => [p.run, p.label, plannerOf(p.plan).length])).toEqual([
      ["51236857612", "original", 33], ["51236857612", "corrected", 32], ["51257291642", "original", 20], ["51257291642", "corrected", 26],
    ]);
    expect(plans.slice(0, 2).map((p) => p.plan.steps.length)).toEqual([7, 24]);
  });

  it("the M1 inventory requires 50 requirements: the 15 items restating the file-scope allowlist are enforced, not cited", () => {
    expect(INVENTORY).toHaveLength(70);
    expect(requiredRequirements(INVENTORY)).toHaveLength(50);
    expect(INVENTORY.filter((i) => i.enforced).map((i) => i.id)).toEqual(Array.from({ length: 15 }, (_, i) => `S-${String(56 + i).padStart(3, "0")}`));
    // Without the scope, or with a scope that differs by one path, nothing is exempted.
    expect(requiredRequirements(buildRequirementInventory(PAYLOAD))).toHaveLength(65);
    expect(requiredRequirements(buildRequirementInventory(PAYLOAD, M1_PERMITTED_PATHS.slice(1)))).toHaveLength(65);
    expect(requiredRequirements(buildRequirementInventory(PAYLOAD, [...M1_PERMITTED_PATHS, "src/extra.js"]))).toHaveLength(65);
  });

  it("every recorded plan, including both refused corrections, passes the production gate as it stands", () => {
    for (const p of plans) expect(planGate(p.plan, true, S, INVENTORY, CAPACITY), `${p.run} ${p.label}`).toEqual([]);
  });

  it("normalization completes coverage deterministically: every required requirement is cited, uncited ones verbatim by the controller", () => {
    for (const p of plans) {
      const { obligations, notes } = normalizeObligations(INVENTORY, plannerOf(p.plan));
      const cited = new Set(obligations.flatMap(citedRequirements));
      for (const item of requiredRequirements(INVENTORY)) expect(cited.has(item.id), `${p.run} ${p.label} ${item.id}`).toBe(true);
      // The planner's own entries stay first and unchanged (none of them repeats another or cites an unknown identifier).
      expect(obligations.slice(0, plannerOf(p.plan).length)).toEqual(plannerOf(p.plan));
      for (const added of obligations.slice(plannerOf(p.plan).length)) {
        expect(added).toMatch(/controller-added: requirements the plan did not cite, quoted verbatim/);
        for (const id of citedRequirements(added)) expect(added).toContain(requirementText(INVENTORY, INVENTORY.find((i) => i.id === id)!));
      }
      expect(() => createRequirements(M1_OPERATOR_CHECKS, obligations, INVENTORY)).not.toThrow();
      expect(notes.length > 0).toBe(obligations.length > plannerOf(p.plan).length);
    }
    // Run 51257291642's first plan left S-001 and S-002 uncited (S-056 is now enforced).
    expect(normalizeObligations(INVENTORY, plannerOf(plans[2]!.plan)).notes.join(" ")).toMatch(/for 2 uncited requirement\(s\): S-001, S-002$/);
  });

  it("each normalized plan fits the reviewer's verdict budget, which is half the per-call output cap", () => {
    for (const p of plans) {
      const criteria = [...M1_OPERATOR_CHECKS, ...normalizeObligations(INVENTORY, plannerOf(p.plan)).obligations, ...STANDARD_CRITERIA];
      expect(reviewVerdictTokens(criteria), `${p.run} ${p.label}`).toBeLessThanOrEqual(CAPACITY.budgetTokens);
    }
  });

  it("over capacity, the correction states every constraint at once and never asks to split or to drop", () => {
    const tight = { ...CAPACITY, budgetTokens: 4000 };
    const issues = planGate(plans[3]!.plan, true, S, INVENTORY, tight);
    expect(issues).toHaveLength(1);
    const [issue] = issues as [string];
    expect(issue).toMatch(/27 obligation\(s\) citing \d+ requirement\(s\) need an estimated \d+ verdict tokens, but 4000 are available/);
    expect(issue).toMatch(/cite each identifier once \(cited more than once: .*S-051 \(3×\)/);
    expect(issue).toMatch(/do not drop requirements: any requirement you do not cite is added back by the controller/);
    expect(issue).not.toMatch(/split/);
    const prompt = planCorrectionPrompt(issues, PAYLOAD, undefined, inventoryPlanningSection(INVENTORY, M1_OPERATOR_CHECKS));
    expect(prompt).toMatch(/Fix all of the following problems together in one plan/);
    expect(prompt).toContain("S-070 (enforced by the controller's file-scope check; no citation needed)");
    expect(prompt).not.toMatch(/at most 24/);
  });
});
