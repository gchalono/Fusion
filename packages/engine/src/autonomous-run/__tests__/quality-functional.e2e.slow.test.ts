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

  // FNXC:AutonomousRunPlanning 2026-12-23-03:56: M1 run 51236857612 remediation through the real controller: inventory, per-requirement review, explicit capacity refusal.
  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: an uncited plan is completed by the controller instead of corrected (M1 run 51257291642 remediation), so a single planner turn reaches delivery.
  it("completes an uncited plan with a verbatim controller obligation, then delivers with per-requirement review", () => {
    const r = runScenario("trace-plan-completes");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.state.plan?.requirementInventory?.map((x: { id: string }) => x.id)).toEqual(["S-001", "S-002", "S-003", "S-004"]);
    expect(r.state.requirements?.[2]).toMatchObject({ id: "REQ-002", source: "planner", covers: ["S-001", "S-002", "S-003", "S-004"] });
    expect(r.state.requirements?.[2]?.criterion).toMatch(/controller-added: requirements the plan did not cite, quoted verbatim/);
    expect(r.events.some((e: string) => e.startsWith("plan-normalized:") && /4 uncited requirement\(s\): S-001, S-002, S-003, S-004/.test(e))).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(false);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(1);
    // FNXC:AutonomousRunScope 2026-12-23-07:45: an authorized implementation passes the post-turn scope check without a repair turn.
    expect(r.events.some((e: string) => e.startsWith("scope-violation:"))).toBe(false);
    expect(r.coderScopeRepairPrompts).toEqual([]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunScope 2026-12-23-07:45:
  Operator directive after M1 live run 51277139284: file scope is checked after every coder turn, before verification and review; a violation is a repair with the exact paths, kinds and permitted paths, inside the repair budget; a persistent violation stalls and nothing is delivered.
  */
  it("returns an unauthorized file to the coder before review, then reviews and delivers the repaired change", () => {
    const r = runScenario("scope-repair");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual(["scope-violation:file scope refused the change after the coder turn: helper.py (unauthorized-path)"]);
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    const prompt = r.coderScopeRepairPrompts[0];
    expect(prompt).toContain("- helper.py: unauthorized-path");
    for (const line of ["- README.md (A)", "- calc.py (M)", "- test_calc.py (M)"]) expect(prompt).toContain(line);
    // The reviewer saw only the repaired change: its first request comes after the last coder turn.
    expect(r.roleSequence.indexOf("reviewer")).toBeGreaterThan(r.roleSequence.lastIndexOf("coder"));
    expect(r.remoteBranchFiles).not.toContain("helper.py");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("stops a persistent scope violation through the repair-loop stagnation rules, without review or delivery", () => {
    const r = runScenario("scope-persistent");
    expect(r.state.outcome, r.state.failureReason).toBe("stalled");
    expect(r.state.stagnation).toMatchObject({ phase: "repair", kind: "unchanged_patch" });
    expect(r.state.stagnation.evidence).toContain("failing check: scope");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toHaveLength(3);
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).toBeFalsy();
  });

  it("replays M1 live run 51277139284 offline: its src/service.js is returned to the coder as a scope repair before any review", () => {
    const r = runScenario("scope-recorded-m1");
    expect(r.roleSequence.slice(0, 2), r.state.failureReason).toEqual(["planner", "planner"]);
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual(["scope-violation:file scope refused the change after the coder turn: src/service.js (unauthorized-path)"]);
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    expect(r.coderScopeRepairPrompts[0]).toContain("- src/service.js: unauthorized-path");
    expect(r.coderScopeRepairPrompts[0]).toContain("- src/store.js (A)");
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.outcome).toBe("blocked");
    expect(r.state.commit).toBeUndefined();
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: both failed M1 live runs' first planner answers, replayed through the real controller with the real M1 allowlist, are accepted without a correction and reach the coder with every required requirement traced.
  it.each([["trace-recorded-m1", 33], ["trace-recorded-m1-2", 20]] as const)("%s: the recorded first M1 plan is accepted and handed to the coder with full traceability", (scenarioName, plannerEntries) => {
    const r = runScenario(scenarioName);
    expect(r.roleSequence.slice(0, 2), r.state.failureReason).toEqual(["planner", "coder"]);
    expect(r.state.outcome).toBe("blocked");
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(false);
    const planner = (r.state.requirements ?? []).filter((x: { source: string }) => x.source === "planner");
    expect(planner.length).toBeGreaterThanOrEqual(plannerEntries);
    const covered = new Set(planner.flatMap((x: { covers?: string[] }) => x.covers ?? []));
    expect(covered.size).toBeGreaterThanOrEqual(50);
    for (const id of ["S-001", "S-005", "S-055"]) expect(covered.has(id)).toBe(true);
    expect(r.plannerLastPrompts[0]).toContain("S-070 (enforced by the controller's file-scope check; no citation needed)");
    expect(r.coderFirstPrompt).toContain("Stable requirement identifiers (do not omit any)");
    expect(r.state.commit).toBeUndefined();
  });

  it("refuses an assignment beyond review capacity before any planner request", () => {
    const r = runScenario("trace-over-capacity");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/^specification exceeds supported review capacity: judging its 401 requirements/);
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
