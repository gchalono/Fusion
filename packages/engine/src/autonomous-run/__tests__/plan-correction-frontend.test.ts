import { describe, expect, it } from "vitest";
import { planCorrectionPrompt, planDiagnostics } from "../plan-quality.js";
import { frontendCriteriaGuide, setupFrontend } from "../browser-review.js";
import { parsePlan, STANDARD_CRITERIA } from "../prompts.js";

const OP = ["form rejects nonnumeric input", "results appear in the web view"];
describe("P-10: corrected plans preserve reviewed frontend identity", () => {
  it("retains Claude-3's authoritative operator numbering in correction request", () => {
    const prompt = planCorrectionPrompt(["missing steps"], "Improve the form", frontendCriteriaGuide(OP));
    expect(prompt).toContain("frontend");
    expect(prompt).toContain("start, url and criteria");
    expect(prompt).toContain("1. form rejects nonnumeric input");
    expect(prompt).toContain("2. results appear in the web view");
    expect(prompt).not.toContain("planner-authored criterion ID 3");
  });
  it("keeps the no-browser baseline correction unchanged", () => {
    const prompt = planCorrectionPrompt(["missing steps"], "Fix a pure backend parser");
    expect(prompt).not.toContain("frontend declaration");
    expect(prompt).not.toContain("operator criterion");
  });
  it("valid frontend IDs still require browser review with extra F2 obligations", () => {
    const plan = parsePlan(" "+ "```json\n" + JSON.stringify({
      title: "Frontend", summary: "form", steps: ["Implement"], files: ["form.js"],
      acceptanceCriteria: ["frontend tests"], frontend: {
        start: "python3 -m http.server {port} --bind 127.0.0.1",
        url: "http://127.0.0.1:{port}/", criteria: [2],
      },
    }) + "\n```", "Improve the form");
    plan.acceptanceCriteria = [...OP, "Additional planner obligation", ...STANDARD_CRITERIA];
    const frontend = setupFrontend(plan, {}, OP.length)!;
    expect(frontend.criteria).toEqual([2, plan.acceptanceCriteria.length]);
    expect(frontend.criteriaFallback).toBeUndefined();
  });
  it("malformed frontend IDs fail closed to all operator requirements", () => {
    const plan = parsePlan(" "+ "```json\n" + JSON.stringify({
      title: "Frontend", steps: ["Implement"], files: ["form.js"],
      acceptanceCriteria: ["frontend tests"], frontend: {
        start: "python3 -m http.server {port} --bind 127.0.0.1",
        url: "http://127.0.0.1:{port}/", criteria: [3, 5],
      },
    }) + "\n```", "Improve the form");
    plan.acceptanceCriteria = [...OP, "Planner obligation", ...STANDARD_CRITERIA];
    const frontend = setupFrontend(plan, {}, OP.length)!;
    expect(frontend.criteria).toEqual([1, 2, plan.acceptanceCriteria.length]);
    expect(frontend.criteriaFallback).toMatch(/not all valid/);
  });
});