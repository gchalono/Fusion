/**
 * Post-release functional quality gates: actual Fusion controller, scripted
 * OpenAI-compatible server, OS sandbox and local bare Git. Not a helper mock.
 * These tests cannot be treated as passing until a qualified host runs them.
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();
const { runPhases } = scenarioRunner("recovery-driver.ts");
describe("quality integration: controller-level acceptance and refusal", () => {
  it("corrects one malformed plan and delivers through real verification and review", () => {
    const r = runScenario("quality-plan-corrects");
    expect(r.state.outcome).toBe("success");
    expect(r.state.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.state.requirements?.[0]?.controllerProof?.tree).toBe(r.state.approval?.tree);
    expect(r.state.requirements?.[1]?.controllerProof).toBeUndefined();
    expect(r.state.verifications.at(-1)?.evidenceKind).toBe("tests");
    expect(r.state.verifications.at(-1)?.testCountProven).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(true);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.remoteBranches).toContain(r.state.workspace.branch);
    expect(r.leftover).toMatchObject({planner: 0, coder: 0, reviewer: 0});
  });

  it("refuses two malformed planner responses before any coder dispatch or delivery", () => {
    const r = runScenario("quality-plan-refuses");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/planner did not provide a usable plan/);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.roleSequence).not.toContain("coder");
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-03:56: M1 run 51236857612 remediation through the real controller: inventory, one targeted correction, per-requirement review, explicit capacity refusal.
  it("corrects an uncited plan once by naming its uncovered requirements, then delivers with per-requirement review", () => {
    const r = runScenario("trace-plan-corrects");
    expect(r.state.outcome).toBe("success");
    expect(r.state.plan?.requirementInventory?.map((x: { id: string }) => x.id)).toEqual(["S-001", "S-002", "S-003", "S-004"]);
    expect(r.state.requirements?.[1]).toMatchObject({ id: "REQ-001", covers: ["S-001", "S-002", "S-003", "S-004"] });
    const correction = r.events.find((e: string) => e.startsWith("plan-correction:")) ?? "";
    expect(correction).toMatch(/cites no requirement identifier/);
    expect(correction).toMatch(/4 requirement\(s\) are not cited by any acceptanceCriteria entry: S-001/);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-04:49: the recorded M1 planner outputs (33, then 32 uncited criteria) through the real controller: the correction names the field, the count and the inventory, and the refusal reports the corrected plan's own count.
  it("replays the recorded M1 planner outputs: a targeted correction, then an explicit refusal before any coder request", () => {
    const r = runScenario("trace-recorded-m1");
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toMatch(/^planner did not provide a usable plan after one correction: acceptanceCriteria has 32 entries but at most 24 are allowed \(the limit applies only to acceptanceCriteria; steps are not limited/);
    expect(r.state.failureReason).toMatch(/65 requirement\(s\) are not cited by any acceptanceCriteria entry/);
    const correction = r.events.find((e: string) => e.startsWith("plan-correction:")) ?? "";
    expect(correction).toMatch(/acceptanceCriteria has 33 entries but at most 24/);
    expect(r.plannerLastPrompts).toHaveLength(2);
    expect(r.plannerLastPrompts[0]).toContain("<requirements>");
    expect(r.plannerLastPrompts[1]).toMatch(/^The previous plan cannot be used/);
    expect(r.plannerLastPrompts[1]).toContain("acceptanceCriteria has 33 entries but at most 24 are allowed");
    expect(r.plannerLastPrompts[1]).toContain("S-070");
    expect(r.plannerLastPrompts[1]).not.toMatch(/review obligation/i);
    expect(r.roleSequence).toEqual(["planner", "planner"]);
    expect(r.leftover).toMatchObject({ planner: 0 });
    expect(r.state.commit).toBeUndefined();
  });

  it("refuses an assignment beyond planning capacity before any planner request", () => {
    const r = runScenario("trace-over-capacity");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/exceeds supported planning capacity: 98 requirements need at least 25 acceptance criteria/);
    expect(r.roleSequence).toEqual([]);
    expect(r.state.commit).toBeUndefined();
  });

  it("rejects superficial exit-zero verification instead of approving or pushing", () => {
    const r = runScenario("quality-no-test-evidence");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.verifications.length).toBeGreaterThan(0);
    expect(r.state.verifications[0]).toMatchObject({
      evidenceKind: "unsubstantiated", passed: false, testCountProven: false,
    });
    expect(r.state.approval).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
    expect(r.roleSequence).not.toContain("reviewer");
  });

  it("preserves stable requirement identity and verification origin across real process interruption", () => {
    const { exits, result: r } = runPhases("verification", ["first", "resume"]);
    expect(exits[0]).toEqual({ status: null, signal: "SIGKILL" });
    expect(r.crashed?.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.state.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.crashed.verifySource).toBe("planner");
    expect(r.state.verifySource).toBe("planner");
    expect(r.state.outcome).toBe("success");
    expect(r.state.verifications.at(-1)?.passed).toBe(true);
    expect(r.remoteCommits).toBe(0);
  });
});
