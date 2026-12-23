/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:33:
 * Context inheritance (inherit.ts): when a follow-up may reuse the parent's plan, when it must plan again with the parent's evidence, and what the planner is told.
 * Pins: reuse only for the same task, operator scope and base commit after a parent whose plan execution did not refute; the reused response carries the parent's latest (replanned) task graph; a refuted plan is never reused; the evidence section carries the failing output and the stop task and says nothing is applied from the parent.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideInheritance, loadParent, parentContextSection, planRefuted, type ParentState } from "../inherit.js";
import type { PlanTask } from "../task-graph.js";

const TASKS: PlanTask[] = [
  { id: "T1", title: "errors", dependsOn: [], deliverables: ["shared/errors.js"], acceptance: ["new AppError('x').code returns 'APP'"] },
  { id: "T4", title: "validation", dependsOn: [], deliverables: ["shared/validate.js"], acceptance: ["valid('a!') returns false"] },
  { id: "T2", title: "model", dependsOn: ["T1", "T4"], deliverables: ["core/model.js"], acceptance: ["user('a!') throws AppError"] },
];
const RAW = "```json\n" + JSON.stringify({ title: "Users", summary: "s", steps: ["a"], files: ["shared/errors.js", "core/model.js"], acceptanceCriteria: ["x"], tasks: TASKS.filter(t => t.id !== "T4") }) + "\n```";
const parent = (over: Partial<ParentState> = {}): ParentState => ({
  runId: "run-parent", task: "Add users", operatorTask: "Add users", scopeDigest: "d1", workspace: { baseCommit: "c1" },
  completedPhases: ["preparing", "planning", "coding", "verifying"], outcome: "budget_exhausted", failureReason: "spending limit reached",
  plan: { title: "Users", raw: RAW, tasks: TASKS }, verifications: [], ...over,
});
const current = { task: "Add users", scopeDigest: "d1", baseCommit: "c1" };

describe("context inheritance", () => {
  it("reuses the parent's plan, with its latest task graph, for the same task, scope and base", () => {
    const d = decideInheritance(parent(), current);
    expect(d.mode).toBe("reuse-plan");
    if (d.mode !== "reuse-plan") return;
    const body = JSON.parse(d.raw.replace(/^```json\n|\n```$/g, ""));
    expect(body.title).toBe("Users");
    expect(body.tasks.map((t: PlanTask) => t.id)).toEqual(["T1", "T4", "T2"]);
  });

  it("plans again with the parent's evidence whenever the task, scope or base changed, planning was unfinished or execution refuted the plan", () => {
    expect(decideInheritance(parent(), { ...current, task: "Add users and roles" }).reasons).toEqual(["the task text differs from the parent's"]);
    expect(decideInheritance(parent(), { ...current, scopeDigest: "d2" }).reasons).toEqual(["the operator source scope differs from the parent's"]);
    expect(decideInheritance(parent(), { ...current, baseCommit: "c2" }).reasons).toEqual(["the base commit differs from the parent's"]);
    expect(decideInheritance(parent({ completedPhases: ["preparing"] }), current).reasons).toContain("the parent did not finish planning");
    expect(decideInheritance(parent({ plan: { title: "x", raw: "not json" } }), current).reasons).toEqual(["the parent's plan is not available as JSON"]);
    const refuted = parent({ stagedTask: "T2", outcome: "failed", failureReason: "verification still failing after 3 repair attempts: node --test" });
    expect(planRefuted(refuted)).toBe(true);
    expect(decideInheritance(refuted, current)).toMatchObject({ mode: "context", reasons: ["the parent's execution refuted its plan"] });
    expect(planRefuted(parent({ outcome: "stalled", failureReason: "unchanged-patch: the repair did not change the patch" }))).toBe(true);
    // A failure after review began says nothing against the plan.
    expect(planRefuted(parent({ outcome: "unapproved", failureReason: "review repair rounds exhausted", completedPhases: ["planning", "coding", "verifying", "reviewing"] }))).toBe(false);
  });

  it("tells the planner what the parent planned, where it stopped and what failed, and that nothing is applied from it", () => {
    const text = parentContextSection(parent({ outcome: "failed", stagedTask: "T2", failureReason: "verification still failing after 3 repair attempts: node --test",
      verifications: [{ command: "node --test", passed: false, exitCode: 1, outputTail: "Error: Cannot find module '../shared/validate'" }],
      replans: [{ failedTask: "T2", evidence: "e", before: ["T1", "T2"], after: ["T1", "T4", "T2"] }] }));
    expect(text).toContain("run run-parent) ended with outcome failed: verification still failing");
    expect(text).toContain("- T2 model [after T1, T4]: core/model.js");
    expect(text).toContain("Execution stopped at task T2.");
    expect(text).toContain("Cannot find module '../shared/validate'");
    expect(text).toContain("- T2 failed; graph T1,T2 -> T1,T4,T2");
    expect(text).toContain("nothing from the previous attempt is applied");
  });

  it("reads the parent's saved state read-only and reports a missing or unreadable state", () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-inherit-"));
    expect(() => loadParent(dir)).toThrow("no saved state for the parent run");
    writeFileSync(join(dir, "state.json"), "{");
    expect(() => loadParent(dir)).toThrow("is unreadable");
    writeFileSync(join(dir, "state.json"), JSON.stringify(parent()));
    expect(loadParent(dir).runId).toBe("run-parent");
  });
});
