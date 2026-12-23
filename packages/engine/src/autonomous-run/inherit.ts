/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:33:
 * Context inheritance (Claude-2 architecture assignment, priority 6 as directed: dependency-aware planning, evidence-driven replanning, then context inheritance and parallel execution).
 * `--parent-run-id` used to record the parent only in provenance and commit trailers; `--inherit-from-parent` makes a follow-up run use what the parent learned, read-only from the parent's saved state.
 * Plan reuse: when the task text, the operator scope and the base commit are unchanged, and the parent's failure is not attributable to its plan, the parent's accepted plan (including any replanned task graph) is fed through the normal plan gate in place of the first planner response, so no planner turn is spent unless the gate asks for a correction.
 * Context: otherwise the planner receives the parent's plan, outcome and controller evidence (failure reason, last failing verification output, replans), so a follow-up does not repeat a plan that execution already refuted.
 * Never inherited: the parent's workspace, candidate patch, checkpoints or delivery state. Continuing a run in place is `--resume` (recovery owner's domain); a follow-up starts from a fresh workspace.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlanTask } from "./task-graph.js";

/** The subset of a parent's state.json that inheritance reads. Everything is optional: an older or partial state degrades to less context, never to an error. */
export interface ParentState {
  runId: string;
  task?: string;
  operatorTask?: string;
  scopeDigest?: string;
  workspace?: { baseCommit?: string };
  completedPhases?: string[];
  outcome?: string;
  failureReason?: string;
  stagedTask?: string;
  plan?: { title?: string; raw?: string; tasks?: PlanTask[]; files?: string[] };
  verifications?: Array<{ command: string; passed: boolean; exitCode: number | null; outputTail: string }>;
  replans?: Array<{ failedTask: string; evidence: string; before: string[]; after: string[] }>;
}

export type Inheritance =
  | { mode: "reuse-plan"; parent: ParentState; raw: string; reasons: string[] }
  | { mode: "context"; parent: ParentState; reasons: string[] };

/** Read a parent's saved state, read-only. A missing or unreadable state is an operator error reported before anything runs. */
export function loadParent(runDir: string): ParentState {
  const path = join(runDir, "state.json");
  if (!existsSync(path)) throw new Error(`--inherit-from-parent: no saved state for the parent run at ${path}`);
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as ParentState;
    if (typeof state.runId !== "string") throw new Error("no runId");
    return state;
  } catch (error) {
    throw new Error(`--inherit-from-parent: the parent's state at ${path} is unreadable (${error instanceof Error ? error.message : String(error)})`);
  }
}

/**
 * A failure that refutes the parent's plan: a staged task failed, or verification/repairs/scope/stagnation stopped the run before review.
 * Reusing that plan would replay the same failure, so the follow-up plans again with the evidence instead.
 */
export function planRefuted(parent: ParentState): boolean {
  if (parent.stagedTask) return true;
  const reason = parent.failureReason ?? "";
  return /(did not deliver|verification still failing|behavioral differential still failing|file scope still violated|unchanged patch|oscillat|same failure|stalled|repair)/i.test(reason) && !(parent.completedPhases ?? []).includes("reviewing");
}

/** The parent's accepted plan as a planner response, with the latest (possibly replanned) task graph. */
function planResponse(parent: ParentState): string | undefined {
  const raw = parent.plan?.raw;
  if (!raw) return undefined;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  let body: Record<string, unknown>;
  try { body = JSON.parse((fenced ? fenced[1]! : raw).trim()) as Record<string, unknown>; } catch { return undefined; }
  if (parent.plan?.tasks?.length) body = { ...body, tasks: parent.plan.tasks };
  return "```json\n" + JSON.stringify(body) + "\n```";
}

/** Decide how a follow-up run inherits from its parent. */
export function decideInheritance(parent: ParentState, current: { task: string; scopeDigest: string; baseCommit?: string }): Inheritance {
  const reasons: string[] = [];
  if ((parent.operatorTask ?? parent.task) !== current.task) reasons.push("the task text differs from the parent's");
  if (parent.scopeDigest !== current.scopeDigest) reasons.push("the operator source scope differs from the parent's");
  if (current.baseCommit && parent.workspace?.baseCommit && parent.workspace.baseCommit !== current.baseCommit) reasons.push("the base commit differs from the parent's");
  if (!(parent.completedPhases ?? []).includes("planning")) reasons.push("the parent did not finish planning");
  if (planRefuted(parent)) reasons.push("the parent's execution refuted its plan");
  const raw = planResponse(parent);
  if (!raw) reasons.push("the parent's plan is not available as JSON");
  return reasons.length || !raw ? { mode: "context", parent, reasons } : { mode: "reuse-plan", parent, raw, reasons: [] };
}

/** Planner context from the parent: what it planned, how it ended and what the controller observed. Bounded so it cannot crowd out the assignment. */
export function parentContextSection(parent: ParentState): string {
  const lastFailing = [...(parent.verifications ?? [])].reverse().find(v => !v.passed);
  const tasks = parent.plan?.tasks ?? [];
  return [
    `A previous attempt at this work (run ${parent.runId}) ended with outcome ${parent.outcome ?? "unknown"}${parent.failureReason ? `: ${parent.failureReason.slice(0, 600)}` : ""}.`,
    parent.plan?.title ? `Its plan: ${parent.plan.title}${tasks.length ? `\n${tasks.map(t => `- ${t.id} ${t.title}${t.dependsOn.length ? ` [after ${t.dependsOn.join(", ")}]` : ""}: ${t.deliverables.join(", ")}`).join("\n")}` : ""}` : "",
    parent.stagedTask ? `Execution stopped at task ${parent.stagedTask}.` : "",
    lastFailing ? `Its last failing verification \`${lastFailing.command}\` (exit ${lastFailing.exitCode}):\n${lastFailing.outputTail.slice(-2000)}` : "",
    parent.replans?.length ? `Replans during that attempt:\n${parent.replans.map(r => `- ${r.failedTask} failed; graph ${r.before.join(",")} -> ${r.after.join(",")}`).join("\n")}` : "",
    "Use this evidence: do not repeat a plan or decomposition that the previous attempt's execution refuted. The workspace starts fresh from the base commit; nothing from the previous attempt is applied.",
  ].filter(Boolean).join("\n\n");
}
