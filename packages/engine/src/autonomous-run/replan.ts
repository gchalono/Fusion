/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:14:
 * Evidence-driven replanning (Claude-2 architecture assignment, priority 5).
 * Operator requirements: completed work is preserved when subsequent tasks fail or need replanning; downstream tasks consume verified upstream deliverables; replanning is driven by evidence from execution, not by restarting.
 * When a staged task fails with evidence (a deliverable still missing after its repair, verification still failing after the repair budget, or a stalled repair loop), the planner receives the evidence and the verified tasks and returns a revised graph for the remaining work.
 * The revision is accepted only if it is a valid task graph, keeps every verified task exactly (id, deliverables, dependencies, acceptance), and actually changes the unverified part; otherwise the original failure stands.
 * Verified tasks whose files are unchanged are then skipped by runStagedTasks' fingerprint check, so no verified work is redone. Replans per run are capped.
 * Failures without task evidence (provider errors, timeouts, spending limits, sandbox refusals) are never replanned: the classifier returns undefined and the error propagates unchanged to the recovery owner's handling.
 */
import { executionOrder, parsePlanTasks, taskGraphDiagnostics, type PlanTask } from "./task-graph.js";
import { runStagedTasks, type StagedEffects, type TaskProgress } from "./staged-tasks.js";

export const MAX_REPLANS = 3;

export interface ReplanFailure {
  taskId: string;
  /** What execution showed: the controller's own observations (missing files, failing command output), never the coder's claims. */
  evidence: string;
}

export interface ReplanRecord {
  round: number;
  failedTask: string;
  evidence: string;
  /** Task ids before and after, for the event log and the report. */
  before: string[];
  after: string[];
  preserved: string[];
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const sameTask = (a: PlanTask, b: PlanTask) => sameSet(a.deliverables, b.deliverables) && sameSet(a.dependsOn, b.dependsOn) && a.acceptance.join("\n") === b.acceptance.join("\n");

/** A subset of the graph in the full graph's execution order (formatTasks needs a closed graph; these subsets depend on tasks outside them). */
function render(all: readonly PlanTask[], subset: readonly PlanTask[]): string {
  const order = executionOrder(all);
  return [...subset].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map(t => `- ${t.id} ${t.title}${t.dependsOn.length ? ` [after ${t.dependsOn.join(", ")}]` : ""}\n  deliverables: ${t.deliverables.join(", ")}\n  acceptance: ${t.acceptance.join("; ")}`).join("\n");
}

/** Planner instruction: the evidence, the frozen verified tasks, and the unverified remainder to revise. */
export function replanPrompt(tasks: readonly PlanTask[], progress: TaskProgress, failure: ReplanFailure, guide: string): string {
  const verified = tasks.filter(t => progress[t.id]);
  const remaining = tasks.filter(t => !progress[t.id]);
  return [
    `Execution evidence requires replanning. Task ${failure.taskId} failed while being implemented and verified by the controller.`,
    `Evidence observed by the controller:\n${failure.evidence.slice(-4000)}`,
    verified.length ? `Verified tasks (already implemented and verified; keep each exactly as written: same id, deliverables, dependsOn and acceptance; later tasks may depend on them):\n${render(tasks, verified)}` : "No task is verified yet.",
    `Unverified tasks to revise (the failed task and everything not yet verified):\n${render(tasks, remaining)}`,
    "Revise the unverified part so the evidence is addressed: add a missing prerequisite task, correct deliverables to the files the work actually needs, split a task that is too large, or reorder dependencies. Do not re-propose the same unverified tasks unchanged.",
    `Return JSON {"tasks": [...]} with the complete graph: the verified tasks unchanged plus the revised remainder. Use new ids (not already used) for new tasks.`,
    guide,
  ].filter(Boolean).join("\n\n");
}

/** Every reason a revised graph is not acceptable; empty when it may replace the current one. `files` is the set deliverables may name. */
export function replanProblems(previous: readonly PlanTask[], progress: TaskProgress, raw: unknown, files: readonly string[]): { tasks: PlanTask[]; problems: string[] } {
  const { tasks, problems } = parsePlanTasks(raw);
  if (problems.length) return { tasks, problems };
  if (!tasks.length) return { tasks, problems: ["return the complete task graph in \"tasks\""] };
  const issues = taskGraphDiagnostics(tasks, files);
  const byId = new Map(tasks.map(t => [t.id, t]));
  for (const old of previous.filter(t => progress[t.id])) {
    const now = byId.get(old.id);
    if (!now) issues.push(`verified task ${old.id} was removed; keep it unchanged`);
    else if (!sameTask(old, now)) issues.push(`verified task ${old.id} was changed; keep its deliverables, dependsOn and acceptance exactly as before`);
  }
  const unverified = (list: readonly PlanTask[]) => list.filter(t => !progress[t.id]);
  const before = unverified(previous);
  const after = unverified(tasks);
  if (before.length === after.length && before.every(b => { const a = after.find(x => x.id === b.id); return a && sameTask(a, b); })) issues.push("the unverified tasks are unchanged; revise them to address the evidence");
  return { tasks, problems: issues };
}

export interface ReplanEffects extends StagedEffects {
  /** One planner turn; returns the planner's text. */
  plannerTurn(prompt: string): Promise<string>;
  /** Parse the planner's JSON object (the pipeline's extractJson). */
  extract(text: string): Record<string, unknown> | undefined;
  /** Evidence for a failure of task `taskId`, or undefined when the failure is not one replanning can address. */
  evidenceFor(error: unknown, taskId: string): Promise<string | undefined>;
  /** Persist the accepted graph and its record before execution continues, so a resumed run follows the revised graph. */
  saveReplan(tasks: PlanTask[], record: ReplanRecord): Promise<void>;
}

/**
 * runStagedTasks with bounded evidence-driven replanning. `done` is the number of replans already spent (persisted across resumes).
 * Each replan gets one correction when the first revision is unacceptable; an unacceptable correction, or the cap, rethrows the original failure.
 */
export async function runStagedWithReplanning(tasks: PlanTask[], start: TaskProgress, fx: ReplanEffects, opts: { maxReplans: number; done?: number; files: readonly string[]; guide?: string; verifyCommand?: string; firstLead?: string; resumeTask?: string; parallel?: number }): Promise<{ progress: TaskProgress; tasks: PlanTask[]; replans: number }> {
  let current = tasks;
  let progress: TaskProgress = { ...start };
  let replans = opts.done ?? 0;
  let resumeTask = opts.resumeTask;
  let firstLead = opts.firstLead;
  for (;;) {
    let inProgress: string | undefined;
    const tracked: StagedEffects = { ...fx, save: async (p, id) => { progress = p; inProgress = id; await fx.save(p, id); } };
    try {
      progress = await runStagedTasks(current, progress, tracked, { verifyCommand: opts.verifyCommand, firstLead, resumeTask, parallel: opts.parallel });
      return { progress, tasks: current, replans };
    } catch (error) {
      const failed = inProgress;
      const evidence = failed ? await fx.evidenceFor(error, failed) : undefined;
      if (!failed || evidence === undefined) throw error;
      if (replans >= opts.maxReplans) {
        await fx.emit("replan-exhausted", `${failed} failed and the replan limit (${opts.maxReplans}) is spent; the failure stands with ${Object.keys(progress).length} verified task(s) kept`);
        throw error;
      }
      const failure = { taskId: failed, evidence };
      await fx.emit("replan", `${failed} failed with evidence; asking the planner to revise the ${current.filter(t => !progress[t.id]).length} unverified task(s) (replan ${replans + 1} of ${opts.maxReplans})`);
      let text = await fx.plannerTurn(replanPrompt(current, progress, failure, opts.guide ?? ""));
      let result = replanProblems(current, progress, fx.extract(text)?.tasks, opts.files);
      if (result.problems.length) {
        await fx.emit("replan-correction", `revised graph not acceptable: ${result.problems.join("; ")}; one correction`);
        text = await fx.plannerTurn(`The revised task graph is not acceptable:\n${result.problems.map(p => `- ${p}`).join("\n")}\n\n${replanPrompt(current, progress, failure, opts.guide ?? "")}`);
        result = replanProblems(current, progress, fx.extract(text)?.tasks, opts.files);
        if (result.problems.length) {
          await fx.emit("replan-rejected", `revised graph still not acceptable: ${result.problems.join("; ")}; the failure stands`);
          throw error;
        }
      }
      replans++;
      const preserved = current.filter(t => progress[t.id]).map(t => t.id);
      const record: ReplanRecord = { round: replans, failedTask: failed, evidence: evidence.slice(-2000), before: current.map(t => t.id), after: result.tasks.map(t => t.id), preserved };
      // Progress of tasks that no longer exist is dropped; verified tasks keep theirs (their ids and deliverables are unchanged).
      progress = Object.fromEntries(Object.entries(progress).filter(([id]) => result.tasks.some(t => t.id === id)));
      current = result.tasks;
      await fx.saveReplan(current, record);
      await fx.save(progress, undefined);
      await fx.emit("replan-accepted", `graph revised: ${record.before.join(",")} -> ${record.after.join(",")}; verified ${preserved.join(",") || "none"} kept`);
      resumeTask = undefined;
      firstLead = undefined;
    }
  }
}
