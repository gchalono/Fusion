/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
 * Staged task execution (Claude-2 architecture assignment, priority 4 continued).
 * Operator requirements: downstream tasks consume verified upstream deliverables; completed work is preserved when a later task fails or the run is replanned; independent tasks can later run concurrently without conflicting file ownership.
 * The coder implements one plan task per turn in dependency order. After each turn the pipeline's own verification (with its bounded repairs) must pass and the task's deliverables must exist as changes; the task is then recorded with a fingerprint of every verified file.
 * A resumed or replanned run skips every task whose recorded files are unchanged on disk, so verified work is neither redone nor discarded; a task whose files changed since its verification is invalidated and redone.
 * Effects are injected, so the pipeline supplies its real coder turn and verification and tests drive the same orchestration against real repositories.
 */
import { executionOrder, executionWaves, type PlanTask } from "./task-graph.js";

/**
 * FNXC:AutonomousRunIntegration 2026-12-23-19:10:
 * Integration of parallel waves (#129) with coder session recovery (Claude-1 #130): a concurrent coder turn that fails on a session-level fault raises this, and the wave falls back to the sequential path, where coderTurn replaces the poisoned session within the run's bound.
 * Any other failure (blocked, provider outage, budget, deadline) still propagates unchanged.
 */
export class ConcurrentSessionFault extends Error {}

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
  /** Persist progress and the task now in progress (undefined when the staged phase is complete). A wave in progress is its task ids joined with "+". */
  save(progress: TaskProgress, inProgress: string | undefined): Promise<void>;
  /** A coder turn safe to run concurrently with others (its own session in the same workspace); needed for parallel waves. */
  concurrentCoderTurn?(prompt: string, taskId: string, replay: boolean): Promise<void>;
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
 * FNXC:AutonomousRunPlanning 2026-12-23-10:36:
 * Parallel waves (Claude-2 architecture assignment, priority 7: safe parallel implementation).
 * Operator requirement: independent tasks can execute concurrently without conflicting file ownership. Tasks in one wave never depend on each other and, by taskGraphDiagnostics, never share a deliverable.
 * With `parallel` >= 2, the unverified tasks of a wave run their coder turns concurrently (at most `parallel` at a time), each told which files the concurrent tasks own; one controller verification then covers the wave, followed by each task's deliverable check.
 * FNXC:AutonomousRunIntegration 2026-12-23-19:25: concurrent sessions share one work tree and its ignored environment (node_modules, virtualenvs); a concurrent install there is invisible to the ownership check and can corrupt it, so concurrent tasks are told not to change dependencies (a task that needs one fails its turn or verification and is redone sequentially).
 * A wave whose concurrent turns changed files outside the wave's deliverables is not trusted: it is redone task by task on the sequential path. Without `parallel` (or for a single-task wave) execution is exactly the sequential path.
 */
export function concurrentNote(wave: readonly PlanTask[], id: string): string {
  const others = wave.filter(t => t.id !== id);
  return others.length ? `Concurrent tasks (implemented at the same time in this workspace by other engineers; do not create, modify or delete their files, do not run git commands that change the index, branches or working tree, and do not install, upgrade or remove dependencies, since the environment is shared):\n${others.map(o => `- ${o.id} ${o.title}: ${o.deliverables.join(", ")}`).join("\n")}` : "";
}

/**
 * Run the plan's tasks in dependency order; returns the final progress. `resumeTask` is the task (or "+"-joined wave) that was in progress when the run stopped.
 * Throws the verification failure (progress for every earlier task is already saved) or StagedTaskFailure for a deliverable still missing after one repair.
 */
export async function runStagedTasks(tasks: readonly PlanTask[], start: TaskProgress, fx: StagedEffects, opts: { verifyCommand?: string; firstLead?: string; resumeTask?: string; parallel?: number } = {}): Promise<TaskProgress> {
  const progress: TaskProgress = { ...start };
  const byId = new Map(tasks.map(t => [t.id, t]));
  const resumed = new Set(opts.resumeTask?.split("+") ?? []);
  let first = true;
  const lead = () => { const l = first && !opts.resumeTask ? opts.firstLead ?? "" : ""; first = false; return l; };

  /** Keep a verified task whose files are unchanged; drop one whose files changed. Returns true when kept. */
  const preserved = async (id: string): Promise<boolean> => {
    const recorded = progress[id];
    if (!recorded) return false;
    if (same(recorded.fingerprints, await fx.fingerprint(Object.keys(recorded.fingerprints)))) {
      await fx.emit("task-preserved", `${id} already verified; its files are unchanged, so it is kept and not redone`);
      return true;
    }
    delete progress[id];
    await fx.emit("task-invalidated", `${id} was verified earlier but its files changed since; it is redone`);
    return false;
  };

  /** Deliverable check with one repair turn; throws StagedTaskFailure when still missing. Returns the coder turns used and the verification command. */
  const deliver = async (task: PlanTask, command: string | undefined): Promise<{ turns: number; command: string | undefined }> => {
    let missing = await missingOf(task, fx);
    if (!missing.length) return { turns: 0, command };
    await fx.emit("task-incomplete", `${task.id} finished without changing ${missing.join(", ")}; one repair turn`);
    await fx.coderTurn(missingDeliverablesPrompt(task, missing), task.id, false);
    command = await fx.verify(task.id);
    missing = await missingOf(task, fx);
    if (missing.length) throw new StagedTaskFailure(`task ${task.id} did not deliver ${missing.join(", ")} after a repair turn`, task.id, missing);
    return { turns: 1, command };
  };

  /** Deliverables lost by each task invalidated in record(), for the bounded failure message. */
  const lost = new Map<string, string[]>();

  /*
  FNXC:AutonomousRunPlanning 2026-12-24-09:20:
  Architecture qualification (execution reliability sprint, DealSpec#23): verified upstream work must not be lost silently to a later task.
  An earlier verified task whose deliverable is no longer changed from the base (deleted, or restored to base content by a later turn) is not re-recorded with the lost content's fingerprint: it is invalidated, named in a task-invalidated event, and redone by the bounded redo pass below.
  A legitimate downstream edit that keeps the deliverable changed still refreshes the fingerprint, as before.
  */
  const record = async (task: PlanTask, turns: number, command: string | undefined, via = "") => {
    progress[task.id] = { status: "verified", fingerprints: await fx.fingerprint(task.deliverables), turns };
    // Earlier verified tasks were covered by this verification too: refresh their fingerprints so a legitimate downstream edit does not invalidate them on resume.
    for (const [other, rec] of Object.entries(progress)) {
      if (other === task.id) continue;
      const otherTask = byId.get(other);
      const missing = otherTask ? await missingOf(otherTask, fx) : [];
      if (missing.length) {
        delete progress[other];
        lost.set(other, missing);
        await fx.emit("task-invalidated", `${other} was verified earlier but ${missing.join(", ")} is no longer changed after ${task.id}${via}; it is redone`);
        continue;
      }
      rec.fingerprints = await fx.fingerprint(Object.keys(rec.fingerprints));
    }
    await fx.emit("task-verified", `${task.id} verified${command ? ` by ${command}` : ""} after ${turns} coder turn(s)${via}`);
  };

  /** Fingerprints of the files changed now plus every file in `before`, so a file restored to its base content still counts as changed relative to `before`. */
  const touchedSince = async (before: Record<string, string | null>) => {
    const now = await fx.fingerprint([...new Set([...Object.keys(before), ...await fx.changedFiles()])]);
    return Object.keys(now).filter(p => now[p] !== before[p]);
  };

  const sequential = async (task: PlanTask) => {
    const id = task.id;
    await fx.save(progress, id);
    const touchedBefore = await fx.fingerprint(await fx.changedFiles());
    await fx.emit("task-start", `${id} ${task.title} (deliverables: ${task.deliverables.join(", ")})`);
    await fx.coderTurn(taskPrompt(tasks, id, progress, opts.verifyCommand, lead()), id, resumed.has(id));
    const delivered = await deliver(task, await fx.verify(id));
    // Ownership is advisory here (the operator file scope is enforced by the delivery gate): report files this task changed outside its own deliverables.
    const outside = (await touchedSince(touchedBefore)).filter(p => !task.deliverables.includes(p));
    if (outside.length) await fx.emit("task-ownership", `${id} also changed ${outside.join(", ")}, outside its deliverables`);
    await record(task, 1 + delivered.turns, delivered.command);
    await fx.save(progress, undefined);
  };

  /*
  FNXC:AutonomousRunPlanning 2026-12-24-09:20:
  Bounded redo pass: after the last wave, a task invalidated by a later task's turn (its deliverable lost) is redone once; tasks whose files are unchanged are kept by the fingerprint check, so no other verified work is repeated.
  A deliverable lost again after that pass fails the staged phase with StagedTaskFailure (evidence for replanning), never a "verified" record of missing work.
  */
  for (let pass = 1; ; pass++) {
  for (const waveIds of executionWaves(tasks)) {
    const pending: PlanTask[] = [];
    for (const id of waveIds) if (!(await preserved(id))) pending.push(byId.get(id)!);
    const width = Math.min(opts.parallel ?? 1, pending.length);
    if (width < 2 || !fx.concurrentCoderTurn) {
      for (const task of pending) await sequential(task);
      continue;
    }
    const waveId = pending.map(t => t.id).join("+");
    await fx.save(progress, waveId);
    const before = await fx.fingerprint(await fx.changedFiles());
    await fx.emit("wave-start", `${waveId}: ${pending.length} independent tasks, at most ${width} concurrent coder turns`);
    const waveLead = lead();
    let fault: ConcurrentSessionFault | undefined;
    for (let i = 0; i < pending.length && !fault; i += width) {
      const chunk = pending.slice(i, i + width);
      const settled = await Promise.allSettled(chunk.map(t => fx.concurrentCoderTurn!(
        [waveLead, taskPrompt(tasks, t.id, progress, opts.verifyCommand), concurrentNote(pending, t.id)].filter(Boolean).join("\n\n"), t.id, resumed.has(t.id))));
      const failed = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      const other = failed.find(r => !(r.reason instanceof ConcurrentSessionFault));
      if (other) throw other.reason;
      fault = failed[0]?.reason as ConcurrentSessionFault | undefined;
    }
    if (fault) {
      // A session-level fault (malformed worker calls, truncated responses) in a concurrent session is recovered on the sequential path, whose coder turns replace a poisoned session; files written so far stay on disk.
      await fx.emit("wave-session-fault", `${waveId}: ${fault.message.slice(0, 200)}; the wave is redone task by task`);
      for (const task of pending) await sequential(task);
      continue;
    }
    const owned = new Set(pending.flatMap(t => t.deliverables));
    // FNXC:AutonomousRunPlanning 2026-12-24-09:20: compared over the files changed before the wave too, so a concurrent turn that restored another task's file to its base content is outside the wave's deliverables, not invisible.
    const outside = (await touchedSince(before)).filter(p => !owned.has(p));
    if (outside.length) {
      await fx.emit("wave-ownership", `${waveId} changed ${outside.join(", ")}, outside the wave's deliverables; the wave is redone task by task`);
      for (const task of pending) await sequential(task);
      continue;
    }
    const command = await fx.verify(waveId);
    for (const task of pending) {
      const delivered = await deliver(task, command);
      await record(task, 1 + delivered.turns, delivered.command, ` in wave ${waveId}`);
      // Durable per task: a later wave member failing its deliverable check must not lose this verification.
      await fx.save(progress, waveId);
    }
    await fx.save(progress, undefined);
  }
  const unverified = tasks.filter(t => !progress[t.id]);
  if (!unverified.length) return progress;
  const head = unverified[0]!;
  const missing = lost.get(head.id) ?? await missingOf(head, fx);
  if (pass >= MAX_STAGED_PASSES) {
    // The lost task is the one in progress, so replanning receives it with the evidence and a resume redoes it.
    await fx.save(progress, head.id);
    throw new StagedTaskFailure(`task ${head.id} was verified, then lost ${missing.join(", ")} to a later task again after it was redone`, head.id, missing);
  }
  await fx.emit("task-redo-pass", `${unverified.map(t => t.id).join(", ")} lost verified deliverables to later tasks; redoing ${unverified.length === 1 ? "it" : "them"} once`);
  }
}

/** Passes over the task graph: the first plus one redo of tasks a later task invalidated. */
export const MAX_STAGED_PASSES = 2;

async function missingOf(task: PlanTask, fx: StagedEffects): Promise<string[]> {
  const changed = new Set(await fx.changedFiles());
  return task.deliverables.filter(d => !changed.has(d));
}
