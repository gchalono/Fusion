/**
 * FNXC:AutonomousRunPlanning 2026-12-23-09:57:
 * Baseline-versus-extension evaluation for dependency-aware planning (Claude-2 architecture assignment: comparative evaluation with realistic multi-module assignments).
 * A labelled corpus of planner outputs for multi-module assignments: valid graphs of several shapes (each also declared in a dependency-violating order) and graphs with one injected structural defect each.
 * Baseline = the existing structural plan check (planDiagnostics) plus execution in declared order; extension = the same plus taskGraphDiagnostics and executionOrder.
 * Measured: defects caught, false positives on valid plans, dependency-order violations, and available parallelism (tasks / critical path).
 */
import { describe, expect, it } from "vitest";
import { planDiagnostics } from "../plan-quality.js";
import { executionOrder, executionWaves, isValidOrder, taskGraphDiagnostics, type PlanTask } from "../task-graph.js";

const task = (id: string, dependsOn: string[], deliverables: string[], acceptance?: string[]): PlanTask =>
  ({ id, title: id, dependsOn, deliverables, acceptance: acceptance ?? [`the ${deliverables[0]} change returns the documented response for a valid and an invalid input`] });

interface Sample { name: string; tasks: PlanTask[]; defect?: string }

const VALID: Sample[] = [
  { name: "chain: schema -> model -> service -> api", tasks: [task("T1", [], ["db/schema.sql"]), task("T2", ["T1"], ["core/model.js"]), task("T3", ["T2"], ["core/service.js"]), task("T4", ["T3"], ["api/routes.js"])] },
  { name: "diamond: shared errors feed core and db, api joins", tasks: [task("T1", [], ["shared/errors.js"]), task("T2", ["T1"], ["core/model.js"]), task("T3", ["T1"], ["db/store.js"]), task("T4", ["T2", "T3"], ["api/users.js"])] },
  { name: "fan-out: one contract, four independent clients", tasks: [task("T1", [], ["contract/types.ts"]), task("T2", ["T1"], ["web/client.ts"]), task("T3", ["T1"], ["cli/client.ts"]), task("T4", ["T1"], ["mobile/client.ts"]), task("T5", ["T1"], ["sdk/client.ts"])] },
  { name: "two independent streams merged by docs", tasks: [task("T1", [], ["auth/token.js"]), task("T2", ["T1"], ["auth/middleware.js"]), task("T3", [], ["billing/invoice.js"]), task("T4", ["T3"], ["billing/api.js"]), task("T5", ["T2", "T4"], ["README.md"])] },
  { name: "shared file edited in sequence", tasks: [task("T1", [], ["core/config.js"]), task("T2", ["T1"], ["core/feature-a.js"]), task("T3", ["T2"], ["core/config.js", "core/feature-b.js"])] },
  { name: "wide refactor with final integration test", tasks: [task("T1", [], ["a/x.js"]), task("T2", [], ["b/x.js"]), task("T3", [], ["c/x.js"]), task("T4", [], ["d/x.js"]), task("T5", ["T1", "T2", "T3", "T4"], ["test/integration.test.js"], ["the integration test exercises every module and a request through the api returns the combined result"])] },
];

const reversed = (s: Sample): PlanTask[] => [...s.tasks].reverse();

const DEFECTIVE: Sample[] = [
  { name: "two-task cycle", defect: "circular", tasks: [task("T1", ["T2"], ["core/model.js"]), task("T2", ["T1"], ["api/users.js"])] },
  { name: "hidden three-task cycle", defect: "circular", tasks: [task("T1", [], ["shared/e.js"]), task("T2", ["T1", "T4"], ["core/m.js"]), task("T3", ["T2"], ["db/s.js"]), task("T4", ["T3"], ["api/u.js"])] },
  { name: "self dependency", defect: "depends on itself", tasks: [task("T1", ["T1"], ["core/model.js"])] },
  { name: "dangling dependency", defect: "unknown task", tasks: [task("T1", [], ["core/model.js"]), task("T2", ["T3"], ["api/users.js"])] },
  { name: "duplicate id", defect: "more than once", tasks: [task("T1", [], ["core/model.js"]), task("T1", [], ["api/users.js"])] },
  { name: "concurrent owners of one file", defect: "both deliver", tasks: [task("T1", [], ["shared/e.js"]), task("T2", ["T1"], ["core/config.js"]), task("T3", ["T1"], ["core/config.js"])] },
  { name: "test-only acceptance", defect: "only asserts", tasks: [task("T1", [], ["core/model.js"], ["all tests pass"])] },
  { name: "build-only acceptance", defect: "only asserts", tasks: [task("T1", [], ["core/model.js"], ["the build succeeds"]), task("T2", ["T1"], ["api/users.js"])] },
  { name: "deliverable outside the plan's files", defect: "not listed in files", tasks: [task("T1", [], ["core/model.js"]), task("T2", ["T1"], ["ghost/hidden.js"])] },
  { name: "task without acceptance", defect: "needs at least one acceptance", tasks: [{ ...task("T1", [], ["core/model.js"]), acceptance: [] }] },
  { name: "task without deliverables", defect: "deliverable file", tasks: [task("T1", [], ["core/model.js"]), { ...task("T2", ["T1"], ["x"]), deliverables: [] }] },
];

/** The plan fields the baseline checks, built from the graph so the baseline sees a complete, well-formed plan. */
const planOf = (tasks: PlanTask[], extraFiles: string[] = []) => ({
  title: "Multi-module change", summary: "s",
  steps: tasks.map(t => `${t.id}: ${t.title}`),
  files: [...new Set([...tasks.flatMap(t => t.deliverables), ...extraFiles])].filter(f => !f.startsWith("ghost/")),
  acceptanceCriteria: [...tasks.flatMap(t => t.acceptance), "standard"],
});

describe("dependency-aware planning: baseline vs extension", () => {
  it("catches every injected graph defect with no false positive, and never executes a task before its dependency", () => {
    const valid = VALID.flatMap(s => [s.tasks, reversed(s)]);
    const baselineFalsePositives = valid.filter(g => planDiagnostics(planOf(g), true, 1).length).length;
    const extensionFalsePositives = valid.filter(g => planDiagnostics(planOf(g), true, 1).length || taskGraphDiagnostics(g, planOf(g).files).length).length;

    const caught = (g: PlanTask[], withGraph: boolean) => planDiagnostics(planOf(g), true, 1).length > 0 || (withGraph && taskGraphDiagnostics(g, planOf(g).files).length > 0);
    const baselineCaught = DEFECTIVE.filter(s => caught(s.tasks, false)).length;
    const extensionCaught = DEFECTIVE.filter(s => caught(s.tasks, true)).length;
    const rightReason = DEFECTIVE.filter(s => taskGraphDiagnostics(s.tasks, planOf(s.tasks).files).some(i => i.includes(s.defect!))).length;

    // Order: the baseline executes steps in declared order; the extension executes executionOrder.
    const baselineOrderViolations = valid.filter(g => !isValidOrder(g, g.map(t => t.id))).length;
    const extensionOrderViolations = valid.filter(g => !isValidOrder(g, executionOrder(g))).length;

    const parallelism = VALID.map(s => ({ name: s.name, tasks: s.tasks.length, criticalPath: executionWaves(s.tasks).length }));
    const report = {
      validPlans: valid.length, defectivePlans: DEFECTIVE.length,
      baseline: { defectsCaught: baselineCaught, falsePositives: baselineFalsePositives, orderViolations: baselineOrderViolations },
      extension: { defectsCaught: extensionCaught, defectsCaughtForTheRightReason: rightReason, falsePositives: extensionFalsePositives, orderViolations: extensionOrderViolations },
      parallelism: { perPlan: parallelism, meanIdealSpeedup: +(parallelism.reduce((n, p) => n + p.tasks / p.criticalPath, 0) / parallelism.length).toFixed(2) },
    };
    // Evaluation artifact quoted in the PR; printed so a CI log carries it.
    console.log("TASK_GRAPH_EVAL " + JSON.stringify(report));

    // The baseline catches only the plan with no acceptance at all (its plan-level check); every graph-structural defect passes it.
    expect(DEFECTIVE.filter(s => caught(s.tasks, false)).map(s => s.name)).toEqual(["task without acceptance"]);
    expect(extensionCaught).toBe(DEFECTIVE.length);
    expect(rightReason).toBe(DEFECTIVE.length);
    expect(baselineFalsePositives).toBe(0);
    expect(extensionFalsePositives).toBe(0);
    expect(baselineOrderViolations).toBe(VALID.filter(s => s.tasks.length > 1).length);
    expect(extensionOrderViolations).toBe(0);
    // Waves are concurrency-safe: no file is owned by two tasks of the same wave.
    for (const s of VALID) for (const wave of executionWaves(s.tasks)) {
      const owned = wave.flatMap(id => s.tasks.find(t => t.id === id)!.deliverables);
      expect(new Set(owned).size).toBe(owned.length);
    }
    expect(report.parallelism.meanIdealSpeedup).toBeGreaterThan(1.5);
  });
});
