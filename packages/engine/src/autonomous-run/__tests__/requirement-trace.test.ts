import { describe, expect, it } from "vitest";
import { assertRequirementMapping, createRequirements, plannerOnlyObligations, withOperatorProof, withReviewAssessments } from "../requirement-trace.js";

describe("stable operator and planner requirement identity", () => {
  const operator = ["API returns correct value", "CLI returns appropriate error"];
  const planner = ["Update the REST client", "Document the migration", "Retain backwards compatibility"];
  it("preserves both operator proofs and planner-only review obligations in source order", () => {
    const rows = createRequirements(operator, planner);
    expect(rows.map(r => [r.id, r.source, r.reviewIndex])).toEqual([
      ["OP-001", "operator", 1], ["OP-002", "operator", 2],
      ["REQ-001", "planner", 3], ["REQ-002", "planner", 4], ["REQ-003", "planner", 5],
    ]);
    expect(() => assertRequirementMapping([...operator, ...planner], rows, operator)).not.toThrow();
    expect(() => assertRequirementMapping(["Wrong API", ...operator.slice(1), ...planner], rows, operator)).toThrow(/mapping changed/);
  });
  it("does not promote model assertions into independent controller proof", () => {
    const rows = createRequirements(operator, planner);
    const reviewed = withReviewAssessments(rows, 2, rows.map(r => ({ id: r.reviewIndex, met: true, evidence: "reviewer says yes" })));
    expect(reviewed.every(r => r.review?.met && !r.controllerProof)).toBe(true);
    const proven = withOperatorProof(reviewed, "a".repeat(40));
    expect(proven.slice(0, 2).every(r => r.controllerProof?.kind === "operator_behavior")).toBe(true);
    expect(proven.slice(2).every(r => !r.controllerProof)).toBe(true);
  });
  it("fails closed on missing review assessment and substituted criteria", () => {
    const rows = createRequirements(operator, planner);
    const partial = withReviewAssessments(rows, 1, [{ id: 1, met: true, evidence: "checked" }]);
    expect(partial[1]?.review?.met).toBe(false);
    expect(() => assertRequirementMapping([...operator, ...planner.slice(0, 2)], rows, operator)).toThrow();
  });
  it("accepts an explicitly recorded operator decision amendment but still binds the original operator check", () => {
    const amendment = operator[0] + " [Operator decision C-1: alternative A accepted, with this consequence: limited behavior]";
    const records = createRequirements(operator, planner).map(r => r.reviewIndex === 1 ? { ...r, criterion: amendment } : r);
    expect(() => assertRequirementMapping([amendment, operator[1]!, ...planner], records, operator)).toThrow();
    expect(() => assertRequirementMapping([amendment, operator[1]!, ...planner], records, operator, true)).not.toThrow();
    expect(() => assertRequirementMapping([amendment, operator[1]!, ...planner], records, ["different original", operator[1]!], true)).toThrow();
  });

  it("refuses 25 planner obligations before an unbounded reviewer prompt can be constructed", () => {
    expect(() => createRequirements(operator, Array.from({ length: 25 }, (_, i) => `criterion ${i}`))).toThrow(/24-item/);
  });


  it("drops a planner obligation that only restates an operator criterion, keeping every distinct one in order", () => {
    const planned = ["API returns correct value", "  cli   RETURNS appropriate error ", "Document the migration", "API returns correct value, documented"];
    expect(plannerOnlyObligations(operator, planned)).toEqual(["Document the migration", "API returns correct value, documented"]);
    const rows = createRequirements(operator, plannerOnlyObligations(operator, planned));
    expect(rows.map(r => [r.id, r.source, r.reviewIndex])).toEqual([
      ["OP-001", "operator", 1], ["OP-002", "operator", 2], ["REQ-001", "planner", 3], ["REQ-002", "planner", 4],
    ]);
  });
  it("keeps only the operator rows when every planner obligation restates an operator criterion", () => {
    const rows = createRequirements(operator, plannerOnlyObligations(operator, [...operator]));
    expect(rows.map(r => r.id)).toEqual(["OP-001", "OP-002"]);
    expect(() => assertRequirementMapping([...operator], rows, operator)).not.toThrow();
  });
});
