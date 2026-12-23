/**
 * FNXC:AutonomousRunPlanning 2026-12-23-09:57:
 * Dependency-aware plan decomposition (Claude-2 architecture assignment, priority 4).
 * Operator requirements: each task has explicit dependencies, deliverables and acceptance criteria; the controller detects circular dependencies and invalid ordering; independent tasks can later run concurrently without conflicting file ownership; acceptance reflects actual behavior, not merely developer-written tests passing.
 * This module is pure: it parses the planner's `tasks`, reports every structural problem (fed to the existing bounded plan-correction loop), and derives a stable execution order and parallel waves.
 * It checks the planning structure of acceptance only; behavioral verification of the result stays with the reviewer and verification stages.
 */

export interface PlanTask {
  /** Stable identifier, "T1".."T99". */
  id: string;
  title: string;
  /** Ids of tasks whose verified deliverables this task consumes. */
  dependsOn: string[];
  /** Repository paths this task creates or modifies (its file ownership). */
  deliverables: string[];
  /** Observable behavior that shows this task is done. */
  acceptance: string[];
}

export const MAX_PLAN_TASKS = 12;
const ID = /^T[1-9][0-9]?$/;

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every(v => typeof v === "string") ? value.map(v => (v as string).trim()).filter(Boolean) : undefined;

/** Parse the planner's `tasks` array. Malformed entries are reported, never repaired by guessing. */
export function parsePlanTasks(value: unknown): { tasks: PlanTask[]; problems: string[] } {
  const problems: string[] = [];
  if (value === undefined || value === null) return { tasks: [], problems };
  if (!Array.isArray(value)) return { tasks: [], problems: ["tasks must be an array of task objects"] };
  const tasks: PlanTask[] = [];
  value.forEach((raw, i) => {
    const r = raw as Record<string, unknown> | null;
    const where = `tasks[${i}]`;
    if (!r || typeof r !== "object" || Array.isArray(r)) { problems.push(`${where} is not an object`); return; }
    const id = typeof r.id === "string" ? r.id.trim() : "";
    const dependsOn = strings(r.dependsOn ?? []);
    const deliverables = strings(r.deliverables);
    const acceptance = strings(r.acceptance);
    if (!ID.test(id)) problems.push(`${where} needs an id of the form T1, T2, ...`);
    if (typeof r.title !== "string" || !r.title.trim()) problems.push(`${where} needs a title`);
    if (!dependsOn) problems.push(`${where} dependsOn must be an array of task ids`);
    if (!deliverables) problems.push(`${where} deliverables must be an array of file paths`);
    if (!acceptance) problems.push(`${where} acceptance must be an array of observable behaviors`);
    tasks.push({ id, title: typeof r.title === "string" ? r.title.trim() : "", dependsOn: dependsOn ?? [], deliverables: deliverables ?? [], acceptance: acceptance ?? [] });
  });
  return { tasks, problems };
}

/**
 * A criterion is rejected as non-behavioral only when it asserts test/build/lint execution or mere existence of code AND names no observable outcome.
 * Deliberately conservative: a false positive costs a planner correction, so ambiguous wording is accepted.
 */
const PROCESS_ONLY = [
  /\b(all|the|existing|new|unit|integration)?\s*tests?\s+(suites?\s+)?(pass|passes|are passing|succeed|succeeds|run|runs|are green|go green)\b/i,
  /\b(npm|pnpm|yarn|pytest|go test|cargo test|make test|vitest|jest)\b/i,
  /\bexits?\s+(with\s+)?(code\s+|status\s+)?0\b/i,
  /\b(lint|linter|typecheck|type-check|tsc|build|compil\w*)\s+(passes|succeeds|is clean|is green|works)\b/i,
  /^\s*(the\s+)?(code|implementation|function|module|file|feature)\s+(is\s+)?(written|implemented|added|created|exists|present|done)\.?\s*$/i,
];
const OBSERVABLE = /\b(return|returns|returned|respond|responds|response|status|reject|rejects|refuse|refuses|accept|accepts|print|prints|output|outputs|display|displays|show|shows|render|renders|store|stores|persist|persists|save|saves|emit|emits|raise|raises|throw|throws|error|redirect|redirects|log|logs|header|body|field|value|equals?|contains?|when|given|if|after|before|for (an?|each|every)|[0-9]{2,3}\b)/i;

export function isBehavioralCriterion(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (!PROCESS_ONLY.some(p => p.test(t))) return true;
  // A process phrase is fine when the criterion also names an outcome ("a test proves GET /x returns 404").
  return OBSERVABLE.test(PROCESS_ONLY.reduce((rest, p) => rest.replace(new RegExp(p.source, "gi"), " "), t));
}

/** Cycle through the dependency graph (first found, as a closed path "T1 -> T2 -> T1"), or undefined. Unknown ids are ignored here. */
export function findCycle(tasks: readonly PlanTask[]): string[] | undefined {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | undefined => {
    state.set(id, 1); stack.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      if (state.get(dep) === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (!state.has(dep)) { const c = visit(dep); if (c) return c; }
    }
    stack.pop(); state.set(id, 2);
    return undefined;
  };
  for (const t of tasks) if (!state.has(t.id)) { const c = visit(t.id); if (c) return c.reverse(); }
  return undefined;
}

/** Transitive dependency closure of each task (ids it must wait for). Assumes no cycle. */
function ancestors(tasks: readonly PlanTask[]): Map<string, Set<string>> {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const memo = new Map<string, Set<string>>();
  const of = (id: string): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const out = new Set<string>();
    memo.set(id, out);
    for (const d of byId.get(id)?.dependsOn ?? []) if (byId.has(d)) { out.add(d); for (const a of of(d)) out.add(a); }
    return out;
  };
  for (const t of tasks) of(t.id);
  return memo;
}

/**
 * Every structural problem of a task graph, phrased as an instruction the planner can act on.
 * `files` is plan.files: each deliverable must be listed there, so the advisory scope and the task ownership agree.
 */
export function taskGraphDiagnostics(tasks: readonly PlanTask[], files: readonly string[]): string[] {
  const issues: string[] = [];
  if (tasks.length > MAX_PLAN_TASKS) issues.push(`at most ${MAX_PLAN_TASKS} tasks; merge closely related work (found ${tasks.length})`);
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.id)) issues.push(`task id ${t.id} is used more than once`);
    seen.add(t.id);
  }
  const ids = new Set(tasks.map(t => t.id));
  for (const t of tasks) {
    for (const d of t.dependsOn) {
      if (d === t.id) issues.push(`${t.id} depends on itself`);
      else if (!ids.has(d)) issues.push(`${t.id} depends on unknown task ${d}`);
    }
    if (!t.deliverables.length) issues.push(`${t.id} must name at least one deliverable file`);
    for (const f of t.deliverables) if (!files.includes(f)) issues.push(`${t.id} deliverable ${f} is not listed in files`);
    if (!t.acceptance.length) issues.push(`${t.id} needs at least one acceptance criterion describing observable behavior`);
    for (const a of t.acceptance) if (!isBehavioralCriterion(a)) issues.push(`${t.id} acceptance "${a.slice(0, 80)}" only asserts that tests or tools run; state the observable behavior (inputs and the expected output, response, stored state or error)`);
  }
  const cycle = findCycle(tasks);
  if (cycle) { issues.push(`circular dependency ${cycle.join(" -> ")}; break the cycle so every task can start after its dependencies`); return issues; }
  // Ownership: two tasks that may run concurrently (neither depends on the other, transitively) must not own the same file.
  const anc = ancestors(tasks);
  const owners = new Map<string, string[]>();
  for (const t of tasks) for (const f of new Set(t.deliverables)) owners.set(f, [...(owners.get(f) ?? []), t.id]);
  for (const [file, list] of owners) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i]!, list[j]!];
      if (!anc.get(a)!.has(b) && !anc.get(b)!.has(a)) issues.push(`${a} and ${b} both deliver ${file} but neither depends on the other; make one depend on the other or give the file to one task`);
    }
  }
  return issues;
}

/**
 * Parallel waves: wave k holds the tasks whose dependencies all lie in earlier waves, in declaration order.
 * With a diagnostics-clean graph, tasks in one wave own disjoint files and may run concurrently. Throws on a cycle or unknown dependency.
 */
export function executionWaves(tasks: readonly PlanTask[]): string[][] {
  const ids = new Set(tasks.map(t => t.id));
  const done = new Set<string>();
  const waves: string[][] = [];
  while (done.size < tasks.length) {
    const wave = tasks.filter(t => !done.has(t.id) && t.dependsOn.every(d => { if (!ids.has(d)) throw new Error(`unknown dependency ${d}`); return done.has(d); })).map(t => t.id);
    if (!wave.length) throw new Error("circular task dependency");
    wave.forEach(id => done.add(id));
    waves.push(wave);
  }
  return waves;
}

/** Stable topological order (waves flattened). */
export const executionOrder = (tasks: readonly PlanTask[]): string[] => executionWaves(tasks).flat();

/** True when `order` lists every task once and never before one of its dependencies. */
export function isValidOrder(tasks: readonly PlanTask[], order: readonly string[]): boolean {
  if (order.length !== tasks.length || new Set(order).size !== order.length) return false;
  const pos = new Map(order.map((id, i) => [id, i]));
  return tasks.every(t => pos.has(t.id) && t.dependsOn.every(d => pos.has(d) && pos.get(d)! < pos.get(t.id)!));
}

/** Coder-facing rendering in execution order, with each task's dependencies, deliverables and acceptance. */
export function formatTasks(tasks: readonly PlanTask[]): string {
  const byId = new Map(tasks.map(t => [t.id, t]));
  return executionWaves(tasks).map((wave, w) => `Wave ${w + 1}${wave.length > 1 ? " (independent tasks)" : ""}:\n` + wave.map(id => {
    const t = byId.get(id)!;
    return `- ${t.id} ${t.title}${t.dependsOn.length ? ` [after ${t.dependsOn.join(", ")}]` : ""}\n  deliverables: ${t.deliverables.join(", ")}\n  acceptance: ${t.acceptance.join("; ")}`;
  }).join("\n")).join("\n");
}

export const TASK_GRAPH_GUIDE = `Also decompose the work into "tasks": [{"id": "T1", "title": "...", "dependsOn": [], "deliverables": ["paths this task creates or modifies"], "acceptance": ["observable behavior that shows this task is done"]}].
Each task depends only on tasks whose results it uses; tasks that do not depend on each other must not share a deliverable file. Every deliverable is also listed in "files". At most ${MAX_PLAN_TASKS} tasks.
Acceptance states behavior (inputs and the expected output, response, stored state or error), never just "tests pass" or "the code is written".`;
