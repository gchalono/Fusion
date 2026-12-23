/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
 * Staged task execution (Claude-2 architecture assignment, priority 4 continued).
 * Operator requirements: downstream tasks consume verified upstream deliverables; completed work is preserved when a later task fails or the run is replanned; independent tasks can later run concurrently without conflicting file ownership.
 * The coder implements one plan task per turn in dependency order. After each turn the pipeline's own verification (with its bounded repairs) must pass and the task's deliverables must exist as changes; the task is then recorded with a fingerprint of every verified file.
 * A resumed or replanned run skips every task whose recorded files are unchanged on disk, so verified work is neither redone nor discarded; a task whose files changed since its verification is invalidated and redone.
 * Effects are injected, so the pipeline supplies its real coder turn and verification and tests drive the same orchestration against real repositories.
 */
import { executionOrder, type PlanTask } from "./task-graph.js";

export interface TaskRecord {
  status: "verified";
  /** sha256 (or null for absent) of this task's deliverables at the most recent verification that covered them. */
  fingerprints: Record<string, string | null>;
  /** Coder turns this task used, including the deliverable repair. */
  turns: number;
}

export type TaskProgress = Record<string, TaskRecord>;

export interface StagedEffects {
  /** One coder turn. `replay` is true when the turn re-issues a task interrupted earlier, so the pipeline can wrap it in its recovery prompt. */
  coderTurn(prompt: string, taskId: string, replay: boolean): Promise<void>;
  /** The pipeline's verification with its bounded repair loop; throws when repairs are exhausted. Returns the command that passed, if any. */
  verify(taskId: string): Promise<string | undefined>;
  /** Files that differ from the base commit. */
  changedFiles(): Promise<string[]>;
  /** sha256 of each path's current content, null when absent. */
  fingerprint(paths: readonly string[]): Promise<Record<string, string | null>>;
  emit(type: string, message: string): Promise<void>;
  /** Persist progress and the task now in progress (undefined when the staged phase is complete). */
  save(progress: TaskProgress, inProgress: string | undefined): Promise<void>;
}

export class StagedTaskFailure extends Error {
  constructor(message: string, readonly taskId: string, readonly missing: string[]) { super(message); }
}

const same = (a: Record<string, string | null>, b: Record<string, string | null>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/** Coder instruction for one task: what it owns, the observable acceptance, the verified upstream it builds on, and what not to start yet. */
export function taskPrompt(tasks: readonly PlanTask[], id: string, progress: TaskProgress, verifyCommand: string | undefined, lead = ""): string {
  const order = executionOrder(tasks);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const t = byId.get(id)!;
  const upstream = closure(tasks, id).map(u => byId.get(u)!).filter(u => progress[u.id]);
  const later = order.slice(order.indexOf(id) + 1).map(l => byId.get(l)!);
  return [
    lead,
    `Staged execution: task ${t.id} (${order.indexOf(id) + 1} of ${order.length}). Implement only this task now; the controller verifies it before the next task starts.`,
    `Task ${t.id}: ${t.title}\nDeliverables you own (each must exist as a change when you finish): ${t.deliverables.join(", ")}\nAcceptance (observable behavior; add or extend tests that demonstrate it):\n${t.acceptance.map(a => `- ${a}`).join("\n")}`,
    upstream.length ? `Verified upstream work you build on (already verified by the controller; use its interfaces and change it only where this task's acceptance requires):\n${upstream.map(u => `- ${u.id} ${u.title}: ${u.deliverables.join(", ")}`).join("\n")}` : "",
    later.length ? `Later tasks (do not start them; they run in their own turns):\n${later.map(l => `- ${l.id} ${l.title}`).join("\n")}` : "",
    verifyCommand ? `Run \`${verifyCommand}\` yourself before finishing; it must pass with this task's work included.` : "",
    "Finish with the STATUS line.",
  ].filter(Boolean).join("\n\n");
}

/** Transitive dependencies of `id`, in execution order. */
function closure(tasks: readonly PlanTask[], id: string): string[] {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const seen = new Set<string>();
  const walk = (x: string) => { for (const d of byId.get(x)?.dependsOn ?? []) if (!seen.has(d)) { seen.add(d); walk(d); } };
  walk(id);
  return executionOrder(tasks).filter(x => seen.has(x));
}

export function missingDeliverablesPrompt(task: PlanTask, missing: readonly string[]): string {
  return `Task ${task.id} is not complete: these deliverables are not changed in the repository: ${missing.join(", ")}. Create or modify each of them as the task requires, keep the verification passing, and finish with the STATUS line.`;
}

/**
 * Run the plan's tasks in dependency order; returns the final progress. `resumeTask` is the task that was in progress when the run stopped.
 * Throws the verification failure (progress for every earlier task is already saved) or StagedTaskFailure for a deliverable still missing after one repair.
 */
export async function runStagedTasks(tasks: readonly PlanTask[], start: TaskProgress, fx: StagedEffects, opts: { verifyCommand?: string; firstLead?: string; resumeTask?: string } = {}): Promise<TaskProgress> {
  const progress: TaskProgress = { ...start };
  const byId = new Map(tasks.map(t => [t.id, t]));
  let first = true;
  for (const id of executionOrder(tasks)) {
    const task = byId.get(id)!;
    const recorded = progress[id];
    if (recorded) {
      if (same(recorded.fingerprints, await fx.fingerprint(Object.keys(recorded.fingerprints)))) {
        await fx.emit("task-preserved", `${id} already verified; its files are unchanged, so it is kept and not redone`);
        continue;
      }
      delete progress[id];
      await fx.emit("task-invalidated", `${id} was verified earlier but its files changed since; it is redone`);
    }
    await fx.save(progress, id);
    const touchedBefore = await fx.fingerprint(await fx.changedFiles());
    const lead = first && !opts.resumeTask ? opts.firstLead ?? "" : "";
    await fx.emit("task-start", `${id} ${task.title} (deliverables: ${task.deliverables.join(", ")})`);
    await fx.coderTurn(taskPrompt(tasks, id, progress, opts.verifyCommand, lead), id, opts.resumeTask === id);
    first = false;
    let turns = 1;
    let command = await fx.verify(id);
    let missing = await missingOf(task, fx);
    if (missing.length) {
      await fx.emit("task-incomplete", `${id} finished without changing ${missing.join(", ")}; one repair turn`);
      await fx.coderTurn(missingDeliverablesPrompt(task, missing), id, false);
      turns++;
      command = await fx.verify(id);
      missing = await missingOf(task, fx);
      if (missing.length) throw new StagedTaskFailure(`task ${id} did not deliver ${missing.join(", ")} after a repair turn`, id, missing);
    }
    // Ownership is advisory here (the operator file scope is enforced by the delivery gate): report files this task changed outside its own deliverables.
    const after = await fx.fingerprint(await fx.changedFiles());
    const outside = Object.keys(after).filter(p => after[p] !== touchedBefore[p] && !task.deliverables.includes(p));
    if (outside.length) await fx.emit("task-ownership", `${id} also changed ${outside.join(", ")}, outside its deliverables`);
    progress[id] = { status: "verified", fingerprints: await fx.fingerprint(task.deliverables), turns };
    // Earlier verified tasks were covered by this verification too: refresh their fingerprints so a legitimate downstream edit does not invalidate them on resume.
    for (const [other, rec] of Object.entries(progress)) if (other !== id) rec.fingerprints = await fx.fingerprint(Object.keys(rec.fingerprints));
    await fx.emit("task-verified", `${id} verified${command ? ` by ${command}` : ""} after ${turns} coder turn(s)`);
    await fx.save(progress, undefined);
  }
  return progress;
}

async function missingOf(task: PlanTask, fx: StagedEffects): Promise<string[]> {
  const changed = new Set(await fx.changedFiles());
  return task.deliverables.filter(d => !changed.has(d));
}
