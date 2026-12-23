/**
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49:
 * Operator directive: convert the actual failed planner outputs of M1 live run 51236857612 (33 acceptance criteria, then 32 after the correction) into regression fixtures, and verify that the successor reports accurate acceptanceCriteria count diagnostics and never confuses criteria with implementation steps.
 * fixtures/m1-recorded-plans.json holds the two recorded response contents verbatim (model output only; the recording never holds headers or keys), with the SHA-256 of the exchanges file named in the run's M1 receipt.
 * On engine 374192597 both plans were refused with "limit the plan to 24 distinct, concrete review obligations", and the planner applied that limit to steps (7 to 24) instead of acceptanceCriteria (33 to 32).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_REVIEW_OBLIGATIONS, REVIEW_OBLIGATION_GUIDE, planCorrectionPrompt, planDiagnostics } from "../plan-quality.js";
import { PLANNER_SYSTEM_PROMPT, STANDARD_CRITERIA, parsePlan } from "../prompts.js";
import { buildRequirementInventory, inventoryPlanningSection, planGate, requiredRequirements } from "../requirement-inventory.js";

interface RecordedResponse { label: "original" | "corrected"; exchangeIndex: number; finishReason: string; contentSha256: string; content: string }
const FIXTURES = join(__dirname, "fixtures");
const RECORDED = JSON.parse(readFileSync(join(FIXTURES, "m1-recorded-plans.json"), "utf8")) as { source: { runId: string; exchangesSha256: string }; responses: RecordedResponse[] };
const PAYLOAD = readFileSync(join(FIXTURES, "ledgerline-execution-task.md"), "utf8");
const INVENTORY = buildRequirementInventory(PAYLOAD);
const S = STANDARD_CRITERIA.length;
const response = (label: RecordedResponse["label"]) => RECORDED.responses.find((r) => r.label === label)!;
const planOf = (label: RecordedResponse["label"]) => parsePlan(response(label).content, PAYLOAD);
const gate = (plan: ReturnType<typeof planOf>) => planGate(plan, true, S, INVENTORY);
const countIssue = (n: number) => `acceptanceCriteria has ${n} entries but at most ${MAX_REVIEW_OBLIGATIONS} are allowed (the limit applies only to acceptanceCriteria; steps are not limited and do not count)`;

describe("recorded M1 planner outputs (run 51236857612)", () => {
  it("are the verbatim recorded contents of the run's exchanges file", () => {
    expect(RECORDED.source.runId).toBe("20261223-033812-ledgerline-milestone-1-a-9979");
    // modelRecordings.sha256 in the run's m1-receipt.json.
    expect(RECORDED.source.exchangesSha256).toBe("e78125814574fc327b454d202a5b0d7980f620a7faccfd3c8c8ada525dbc3038");
    for (const r of RECORDED.responses) {
      expect(createHash("sha256").update(r.content).digest("hex")).toBe(r.contentSha256);
      expect(r.finishReason).toBe("stop");
    }
    expect(RECORDED.responses.map((r) => [r.label, r.exchangeIndex])).toEqual([["original", 2], ["corrected", 3]]);
  });

  it("parse to the recorded shapes: 33 criteria in 7 steps, then 32 criteria in 24 steps", () => {
    const original = planOf("original");
    const corrected = planOf("corrected");
    expect([original.acceptanceCriteria.length - S, original.steps.length]).toEqual([33, 7]);
    expect([corrected.acceptanceCriteria.length - S, corrected.steps.length]).toEqual([32, 24]);
    expect(corrected.title).toBe("Build Ledgerline with 24 obligations");
  });

  it("are refused with the exact acceptanceCriteria count, never with the step count", () => {
    for (const [label, count] of [["original", 33], ["corrected", 32]] as const) {
      const issues = gate(planOf(label));
      expect(issues.filter((x) => x.startsWith("acceptanceCriteria has"))).toEqual([expect.stringContaining(countIssue(count))]);
      expect(issues.join(" ")).not.toMatch(/review obligation/i);
      expect(issues.join(" ")).not.toMatch(new RegExp(`\\b${planOf(label).steps.length} (steps|entries in steps)\\b`));
    }
  });

  it("do not confuse criteria with steps: the diagnostics are identical whatever the number of steps", () => {
    const corrected = planOf("corrected");
    const issues = gate(corrected);
    for (const steps of [planOf("original").steps, corrected.steps.slice(0, 1), [...corrected.steps, ...corrected.steps, ...corrected.steps]]) {
      expect(gate({ ...corrected, steps })).toEqual(issues);
    }
    // 24 steps alone are not a problem; only criteria above the limit are.
    expect(planDiagnostics({ ...corrected, acceptanceCriteria: corrected.acceptanceCriteria.slice(-(24 + S)) }, true, S)).toEqual([]);
  });

  it("are refused for citing no requirement identifier, with every one of the 65 required requirements named", () => {
    for (const [label, count] of [["original", 33], ["corrected", 32]] as const) {
      const issues = gate(planOf(label));
      expect(issues.filter((x) => /cites no requirement identifier/.test(x))).toHaveLength(count);
      const missing = issues.find((x) => /requirement\(s\) are not cited/.test(x))!;
      expect(missing).toMatch(/^65 requirement\(s\) are not cited by any acceptanceCriteria entry/);
      for (const item of requiredRequirements(INVENTORY)) expect(missing).toContain(`${item.id} (line ${item.line}:`);
    }
  });

  it("the correction the successor would send names the field, the count, the limit and the inventory, and not the undefined term", () => {
    const issues = gate(planOf("original"));
    const prompt = planCorrectionPrompt(issues, PAYLOAD, undefined, inventoryPlanningSection(INVENTORY, ["operator check"]));
    expect(prompt).toContain(countIssue(33));
    expect(prompt).toContain(REVIEW_OBLIGATION_GUIDE);
    expect(prompt).toMatch(/steps are not limited/);
    expect(prompt).toContain("<requirements>");
    expect(prompt).toContain("S-070");
    expect(prompt).not.toMatch(/review obligation/i);
    expect(prompt).not.toContain("limit the plan to 24 distinct, concrete review obligations");
    // The system prompt the correction is sent under states the same limit; it no longer demands one criterion per requirement.
    expect(PLANNER_SYSTEM_PROMPT).toContain(REVIEW_OBLIGATION_GUIDE);
    expect(PLANNER_SYSTEM_PROMPT).not.toMatch(/split compound requirements/);
  });
});
