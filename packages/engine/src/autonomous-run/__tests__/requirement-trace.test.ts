import { describe, expect, it } from "vitest";
import { assertRequirementMapping, createRequirements, withOperatorProof, withReviewAssessments } from "../requirement-trace.js";
import { buildRequirementInventory, requiredRequirements, requirementText } from "../requirement-inventory.js";
import { operatorChecks } from "../behavior-evidence.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: the fixed 24-obligation refusal is gone (the plan gate sizes the reviewer's verdict); an obligation set that leaves a required identifier uncited or cites an unknown one is still refused, since normalization makes either a controller defect.
  it("records any number of obligations, but refuses obligations that do not trace to the inventory", () => {
    expect(createRequirements(operator, Array.from({ length: 25 }, (_, i) => `criterion ${i}`))).toHaveLength(27);
    const inventory = buildRequirementInventory("Intro.\n- first\n- second");
    expect(() => createRequirements(operator, ["[S-001, S-002] a"], inventory)).toThrow(/uncited S-003/);
    expect(() => createRequirements(operator, ["[S-001, S-002, S-003, S-009] a"], inventory)).toThrow(/unknown S-009/);
    expect(createRequirements(operator, ["[S-001, S-002, S-003] a"], inventory)[2]!.covers).toEqual(["S-001", "S-002", "S-003"]);
  });

  // FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: zero operator rows are allowed only for an explicitly spec-only run; blank operator criteria stay refused.
  it("allows zero operator criteria only in spec-only mode", () => {
    expect(() => createRequirements([], ["Update the REST client"])).toThrow(/operator behavioral criteria missing/);
    const rows = createRequirements([], ["Update the REST client"], [], { specOnly: true });
    expect(rows.map(r => [r.id, r.source, r.reviewIndex])).toEqual([["REQ-001", "planner", 1]]);
    expect(() => assertRequirementMapping(["Update the REST client"], rows, [])).not.toThrow();
    expect(() => createRequirements([" "], [], [], { specOnly: true })).toThrow(/operator behavioral criteria missing/);
  });
});

// FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: an absent or empty check list is spec-only; supplied checks are still validated (a malformed oracle is refused, not ignored).
describe("operator checks are optional", () => {
  const base = { task: "t", baseCommit: "a".repeat(40), baseFiles: ["x.py"], changes: { "x.py": "M" as const } };
  it("treats absent or empty checks as spec-only and still validates supplied checks", () => {
    expect(operatorChecks(base)).toEqual([]);
    expect(operatorChecks({ ...base, checks: [] })).toEqual([]);
    expect(() => operatorChecks({ ...base, checks: [{ criterion: "", entry: "x.py", cases: [] } as never] })).toThrow();
  });
});

// FNXC:AutonomousRunPlanning 2026-12-23-19:55: spec-only smoke run 51421078987 — a bare "Requirements:" label before a list introduces the list instead of becoming an unsatisfiable requirement.
describe("bare list labels", () => {
  it("nests the list under a bare label and does not require the label", () => {
    const inv = buildRequirementInventory("Build a tool.\n\nRequirements:\n\n- reads files\n- prints totals\n");
    expect(inv.map(i => [i.id, i.text, i.introducer, i.parent ?? null])).toEqual([
      ["S-001", "Build a tool.", false, null], ["S-002", "Requirements:", true, null],
      ["S-003", "reads files", false, "S-002"], ["S-004", "prints totals", false, "S-002"],
    ]);
  });

  it("keeps the actual csvstats smoke obligations while exempting its structural label", () => {
    const spec = readFileSync(join(__dirname, "../../../../../.github/smoke/task.md"), "utf8");
    const inventory = buildRequirementInventory(spec);
    const required = requiredRequirements(inventory);
    expect(inventory.some((item) => item.text === "Requirements:" && item.introducer)).toBe(true);
    expect(required.map((item) => item.text).join("\n")).not.toContain("Requirements:");
    for (const expected of ["python3 -m csvstats PATH", "--columns a,b", "--json", "Quoted fields containing commas and newlines", "python3 -m unittest discover -v"]) {
      expect(required.map((item) => item.text).join("\n")).toContain(expected);
    }
  });

  it("handles Markdown headings, plain text labels, nested lists, and substantive colon introductions", () => {
    const spec = [
      "# Assignment", "## Requirements:", "- Read CSV input:", "  - support quoted fields", "  - preserve newlines in quoted fields", "",
      "Output requirements:", "- include numeric summaries", "  - round means to two decimals", "",
      "The CLI must support --json output:", "- emit one JSON object", "",
      "`POST /items` (authenticated):", "- reject unauthenticated calls with 401",
    ].join("\n");
    const inventory = buildRequirementInventory(spec);
    const required = requiredRequirements(inventory);
    expect(inventory.some((item) => item.text === "Requirements:")).toBe(false);
    expect(required.map((item) => item.text)).toEqual(expect.arrayContaining([
      "support quoted fields", "preserve newlines in quoted fields", "round means to two decimals",
      "The CLI must support --json output:", "emit one JSON object", "`POST /items` (authenticated):", "reject unauthenticated calls with 401",
    ]));
    const numeric = inventory.find((item) => item.text === "include numeric summaries")!;
    expect(requirementText(inventory, numeric)).toContain("Output requirements: include numeric summaries");
    expect(required.map((item) => `${item.text} ${item.parent ?? ""}`).join("\n")).toContain("POST /items");
  });
});
