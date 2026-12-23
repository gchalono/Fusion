import { describe, expect, it } from "vitest";
import { planCorrectionPrompt, planDiagnostics } from "../plan-quality.js";

const plan = { title: "Fix parser", steps: ["repair parser"], files: ["src/parser.ts"], acceptanceCriteria: ["edge case works", "existing inputs remain valid", "standard 1", "standard 2"] };
describe("planner completeness and correction", () => {
  it("accepts a one-file, one-step simple assignment without additional inference", () => {
    expect(planDiagnostics(plan, true, 2)).toEqual([]);
  });
  it("reports malformed and incomplete plans with actionable diagnostics", () => {
    const problems = planDiagnostics({ title: "Fix parser", steps: [], files: [], acceptanceCriteria: ["standard 1", "standard 2"] }, false, 2);
    expect(problems).toContain("no parseable plan JSON object");
    expect(problems.join(" ")).toMatch(/step/);
    expect(problems.join(" ")).toMatch(/file/);
    expect(problems.join(" ")).toMatch(/acceptanceCriteria must contain verifiable entries/);
    expect(planCorrectionPrompt(problems, "Keep API compatible")).toContain("Keep API compatible");
  });
  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: the fixed 24-entry cap and the duplicate refusal left this gate; capacity is derived from the reviewer's verdict (plan-capacity.test.ts) and repeated entries are merged by normalizeObligations.
  it("leaves entry count and repeats to the capacity gate and the controller's normalization", () => {
    const many = Array.from({ length: 25 }, (_, i) => `criterion ${i}`);
    expect(planDiagnostics({ ...plan, acceptanceCriteria: [...many, "standard 1", "standard 2"] }, true, 2)).toEqual([]);
    expect(planDiagnostics({ ...plan, acceptanceCriteria: ["Validate error", " validate ERROR ", "standard 1", "standard 2"] }, true, 2)).toEqual([]);
  });
});
