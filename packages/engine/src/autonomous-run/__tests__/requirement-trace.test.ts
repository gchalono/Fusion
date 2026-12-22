import { describe, expect, it } from "vitest";
import { assertRequirementMapping, createRequirements, mapPlannerFrontend, withOperatorProof, withReviewAssessments } from "../requirement-trace.js";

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
  it("fails closed on missing review assessment, substituted criteria, or unsupported frontend IDs", () => {
    const rows = createRequirements(operator, planner);
    const partial = withReviewAssessments(rows, 1, [{ id: 1, met: true, evidence: "checked" }]);
    expect(partial[1]?.review?.met).toBe(false);
    expect(() => assertRequirementMapping([...operator, ...planner.slice(0, 2)], rows, operator)).toThrow();
    expect(() => mapPlannerFrontend({ start: "pnpm dev", url: "http://localhost:{port}/", criteria: [4] }, 3, 2)).toThrow();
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

  it("preserves frontend obligation identity after operator checks are prepended", () => {
    const mapped = mapPlannerFrontend({ start: "pnpm dev", url: "http://127.0.0.1:{port}/", criteria: [1,3] }, 3, 2) as { criteria: number[] };
    expect(mapped.criteria).toEqual([3,5]);
    expect(mapPlannerFrontend(undefined, 3, 2)).toBeUndefined();
  });
});
