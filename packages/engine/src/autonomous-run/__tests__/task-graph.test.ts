/**
 * FNXC:AutonomousRunPlanning 2026-12-23-09:57:
 * Dependency-aware decomposition (task-graph.ts): explicit dependencies, deliverables and behavioral acceptance; cycles, unknown and self dependencies, ownership conflicts and invalid orders are detected; waves give concurrency-safe groups.
 */
import { describe, expect, it } from "vitest";
import { executionOrder, executionWaves, findCycle, formatTasks, isBehavioralCriterion, isValidOrder, parsePlanTasks, taskGraphDiagnostics, type PlanTask } from "../task-graph.js";
import { planTaskGraphProblems } from "../pipeline.js";
import { codingPrompt, parsePlan } from "../prompts.js";

const t = (id: string, dependsOn: string[], deliverables: string[], acceptance = [`GET /${id} returns 200 with the ${id} payload`]): PlanTask => ({ id, title: `task ${id}`, dependsOn, deliverables, acceptance });

describe("parsePlanTasks", () => {
  it("treats an absent graph as empty and reports malformed entries without guessing", () => {
    expect(parsePlanTasks(undefined)).toEqual({ tasks: [], problems: [] });
    expect(parsePlanTasks({}).problems).toEqual(["tasks must be an array of task objects"]);
    const r = parsePlanTasks([{ id: "X", title: "", dependsOn: "T1", deliverables: [1], acceptance: null }, 7]);
    expect(r.problems).toEqual([
      "tasks[0] needs an id of the form T1, T2, ...", "tasks[0] needs a title", "tasks[0] dependsOn must be an array of task ids",
      "tasks[0] deliverables must be an array of file paths", "tasks[0] acceptance must be an array of observable behaviors", "tasks[1] is not an object",
    ]);
  });

  it("parses a well-formed task and defaults a missing dependsOn to none", () => {
    expect(parsePlanTasks([{ id: "T1", title: " model ", deliverables: ["a.js"], acceptance: ["user() returns the email field"] }]).tasks)
      .toEqual([{ id: "T1", title: "model", dependsOn: [], deliverables: ["a.js"], acceptance: ["user() returns the email field"] }]);
  });
});

describe("isBehavioralCriterion", () => {
  it.each([
    "All tests pass", "npm test passes", "The test suite runs green", "pytest exits 0", "Lint passes", "The build succeeds",
    "The code is implemented", "Feature is done",
  ])("rejects process-only %j", c => expect(isBehavioralCriterion(c)).toBe(false));

  it.each([
    "POST /users with an invalid email returns 400 and a field error",
    "subtract(5, 3) returns 2",
    "The CLI prints the total for each category",
    "A test proves that GET /orders/:id returns 404 for an unknown id",
    "Saving a user persists the email field",
    "Unknown flags are rejected with exit status 2 and a usage message",
  ])("accepts behavioral %j", c => expect(isBehavioralCriterion(c)).toBe(true));
});

describe("graph diagnostics", () => {
  const files = ["core.js", "db.js", "api.js", "shared.js"];

  it("a valid diamond graph has no problems and two concurrency-safe middle tasks", () => {
    const g = [t("T1", [], ["shared.js"]), t("T2", ["T1"], ["core.js"]), t("T3", ["T1"], ["db.js"]), t("T4", ["T2", "T3"], ["api.js"])];
    expect(taskGraphDiagnostics(g, files)).toEqual([]);
    expect(executionWaves(g)).toEqual([["T1"], ["T2", "T3"], ["T4"]]);
    expect(executionOrder(g)).toEqual(["T1", "T2", "T3", "T4"]);
  });

  it("detects a cycle with its path, even when tasks are declared out of order", () => {
    const g = [t("T3", ["T2"], ["api.js"]), t("T1", ["T3"], ["core.js"]), t("T2", ["T1"], ["db.js"])];
    const found = findCycle(g)!;
    expect(found[0]).toBe(found.at(-1));
    expect(new Set(found)).toEqual(new Set(["T1", "T2", "T3"]));
    expect(findCycle([t("T1", [], ["core.js"]), t("T2", ["T1"], ["db.js"])])).toBeUndefined();
    const issues = taskGraphDiagnostics(g, files);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^circular dependency (T\d -> ){3}T\d; break the cycle/);
    const cycle = issues[0]!.match(/T\d/g)!;
    expect(cycle[0]).toBe(cycle.at(-1));
    expect(new Set(cycle)).toEqual(new Set(["T1", "T2", "T3"]));
    expect(() => executionWaves(g)).toThrow("circular task dependency");
  });

  it("reports unknown and self dependencies, duplicates, missing deliverables and acceptance", () => {
    const g = [t("T1", ["T1"], ["core.js"]), t("T1", [], []), { ...t("T2", ["T9"], ["ghost.js"]), acceptance: [] }];
    expect(taskGraphDiagnostics(g, files)).toEqual(expect.arrayContaining([
      "task id T1 is used more than once", "T1 depends on itself", "T1 must name at least one deliverable file",
      "T2 depends on unknown task T9", "T2 deliverable ghost.js is not listed in files", "T2 needs at least one acceptance criterion describing observable behavior",
    ]));
  });

  it("flags acceptance that only asserts tests run", () => {
    expect(taskGraphDiagnostics([t("T1", [], ["core.js"], ["all tests pass"])], files)).toEqual([
      `T1 acceptance "all tests pass" only asserts that tests or tools run; state the observable behavior (inputs and the expected output, response, stored state or error)`,
    ]);
  });

  it("refuses two unordered owners of one file but allows ordered owners", () => {
    expect(taskGraphDiagnostics([t("T1", [], ["core.js"]), t("T2", [], ["core.js"])], files))
      .toEqual(["T1 and T2 both deliver core.js but neither depends on the other; make one depend on the other or give the file to one task"]);
    expect(taskGraphDiagnostics([t("T1", [], ["core.js"]), t("T2", ["T1"], ["db.js"]), t("T3", ["T2"], ["core.js"])], files)).toEqual([]);
  });

  it("bounds the number of tasks", () => {
    const many = Array.from({ length: 13 }, (_, i) => t(`T${i + 1}`, [], [`f${i}.js`]));
    expect(taskGraphDiagnostics(many, many.map(x => x.deliverables[0]!))[0]).toBe("at most 12 tasks; merge closely related work (found 13)");
  });

  it("validates an execution order", () => {
    const g = [t("T1", [], ["shared.js"]), t("T2", ["T1"], ["core.js"])];
    expect(isValidOrder(g, ["T1", "T2"])).toBe(true);
    expect(isValidOrder(g, ["T2", "T1"])).toBe(false);
    expect(isValidOrder(g, ["T1"])).toBe(false);
    expect(isValidOrder(g, ["T1", "T1"])).toBe(false);
  });
});

describe("plan gate and coder prompt integration", () => {
  const planText = (tasks: unknown) => "```json\n" + JSON.stringify({ title: "Email", summary: "s", steps: ["s"], files: ["core.js", "api.js"], acceptanceCriteria: ["POST /users returns the email"], verifyCommand: "node --test", tasks }) + "\n```";
  const valid = [
    { id: "T1", title: "model", dependsOn: [], deliverables: ["core.js"], acceptance: ["user() returns the email field"] },
    { id: "T2", title: "endpoint", dependsOn: ["T1"], deliverables: ["api.js"], acceptance: ["POST /users with an email returns 201 echoing it"] },
  ];

  it("advisory accepts a plan without tasks; required demands them", () => {
    const plan = parsePlan(planText(undefined), "task");
    expect(planTaskGraphProblems(plan, "advisory")).toEqual([]);
    expect(planTaskGraphProblems(plan, "required")).toEqual(["decompose the plan into tasks with ids, dependsOn, deliverables and acceptance"]);
  });

  it("routes a cyclic plan into the correction loop and accepts a valid one", () => {
    const cyclic = [{ ...valid[0], dependsOn: ["T2"] }, valid[1]];
    expect(planTaskGraphProblems(parsePlan(planText(cyclic), "task"), "advisory")[0]).toMatch(/^circular dependency/);
    expect(planTaskGraphProblems(parsePlan(planText(valid), "task"), "required")).toEqual([]);
  });

  it("the coder sees the tasks in dependency order with deliverables and acceptance; without tasks the prompt is unchanged", () => {
    const plan = parsePlan(planText(valid), "task");
    const withTasks = codingPrompt("task", { ...plan, tasks: valid as PlanTask[] }, "node --test", false);
    expect(withTasks).toContain("Wave 1:\n- T1 model\n  deliverables: core.js\n  acceptance: user() returns the email field");
    expect(withTasks).toContain("Wave 2:\n- T2 endpoint [after T1]");
    expect(codingPrompt("task", plan, "node --test", false)).not.toContain("Tasks (dependency order");
    expect(formatTasks(valid as PlanTask[])).not.toContain("independent tasks");
  });
});
