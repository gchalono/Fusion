/**
 * FNXC:AutonomousRunPlanning 2026-12-23-04:10:
 * Claude-2 independent review of claude/m1-planner-obligations (429dae824). Failing-first: each case states the invariant the remedy must hold and fails on 429dae824.
 * 1. An introducer's own content (request body shape, "which combine") must reach review: citing its children must also put the introducer's text under judgement, or the introducer must be cited.
 * 2. Obligations that differ only in comparison operators are distinct requirements, not duplicates.
 * 3. Common Markdown structures (unclosed fence, table rows, lettered lists, blockquoted lists) must not collapse several requirements into one identifier.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planDiagnostics } from "../plan-quality.js";
import { buildRequirementInventory, normalizeObligations, requiredRequirements } from "../requirement-inventory.js";
import { formatPlan, reviewPrompt, type Plan } from "../prompts.js";

const M1 = readFileSync(join(__dirname, "fixtures", "ledgerline-execution-task.md"), "utf8");

describe("review of 429dae824: introducer content", () => {
  it("every introducer whose text carries a requirement is either required or judged with each cited child", () => {
    const inventory = buildRequirementInventory(M1);
    const required = new Set(requiredRequirements(inventory).map((r) => r.id));
    // S-042 "Optional query parameters, which combine:" and S-015 (the register body shape) carry requirements stated nowhere in their children.
    const substantive = inventory.filter((r) => r.introducer && /combine|JSON body|\(authenticated\)/.test(r.text));
    expect(substantive.length).toBeGreaterThan(0);
    for (const intro of substantive) {
      const child = inventory.find((r) => r.parent === intro.id)!;
      const plan: Plan = { title: "t", summary: "s", steps: ["x"], files: ["f"], acceptanceCriteria: [`[${child.id}] ${child.text}`], requirementInventory: inventory, raw: "" };
      const judged = required.has(intro.id) || reviewPrompt("task", plan, "diff", "ok").includes(`${child.id}: ${intro.text}`);
      expect(judged, `${intro.id} (${intro.text}) is neither required nor judged with ${child.id}`).toBe(true);
    }
  });
});

describe("review of 429dae824: duplicate detection", () => {
  const gate = (a: string[]) => planDiagnostics({ title: "t", steps: ["s"], files: ["f"], acceptanceCriteria: [...a, "std1", "std2"] }, true, 2);
  it("obligations that differ only in a comparison operator are not duplicates", () => {
    expect(gate(["[S-034] amountCents < 0 returns 400", "[S-034] amountCents > 0 returns 400"])).toEqual([]);
    expect(gate(["[S-044] from <= date", "[S-044] from >= date"])).toEqual([]);
  });
  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: duplicates are merged by the controller instead of refused (a refusal was terminal after one correction); the comparison-operator distinction above still decides what counts as a duplicate.
  it("case, whitespace and trailing punctuation duplicates are merged into one entry", () => {
    expect(normalizeObligations(buildRequirementInventory("one requirement"), ["W001 returns 200", " w001 RETURNS 200. "]).obligations).toEqual(["W001 returns 200"]);
    expect(normalizeObligations(buildRequirementInventory("one requirement"), ["[S-034] amountCents < 0 returns 400", "[S-034] amountCents > 0 returns 400"]).obligations).toHaveLength(2);
  });
});

describe("review of 429dae824: inventory parser does not merge separate requirements", () => {
  const count = (t: string) => requiredRequirements(buildRequirementInventory(t)).length;
  it("an unclosed fence does not swallow the requirements after it", () => {
    expect(count("- R1 returns 200\n```json\n{\"a\":1}\n- R2 returns 404\n- R3 returns 409")).toBeGreaterThanOrEqual(3);
  });
  it("each table row is its own requirement", () => {
    expect(count("Status codes:\n\n| route | status |\n|---|---|\n| GET /a | 200 |\n| GET /b | 404 |\n| GET /c | 409 |")).toBeGreaterThanOrEqual(3);
  });
  it("lettered and blockquoted list items are separate requirements", () => {
    expect(count("Requirements:\na. R1 returns 200\nb. R2 returns 404\nc. R3 returns 409")).toBeGreaterThanOrEqual(3);
    expect(count("> - R1 returns 200\n> - R2 returns 404")).toBeGreaterThanOrEqual(2);
  });
  it("the M1 payload is unaffected by these structures (balanced fences, no tables)", () => {
    expect(requiredRequirements(buildRequirementInventory(M1))).toHaveLength(65);
  });
});
