/**
 * FNXC:AutonomousRunPlanning 2026-12-24-02:40:
 * Architecture qualification of staged execution (#125/#129, execution reliability sprint, DealSpec#23): verified upstream work must not be silently lost by a later task.
 * The wave ownership check compared only files that were still changed after the wave, so a concurrent task that restored a verified upstream file to its base content was invisible to it; record() then refreshed the upstream task's fingerprints to the reverted content and the staged phase finished with that task "verified" but its deliverable gone.
 * In-memory repository and scripted effects: the orchestration under test is runStagedTasks itself.
 */
import { describe, expect, it } from "vitest";
import { runStagedTasks, StagedTaskFailure, type StagedEffects, type TaskProgress } from "../staged-tasks.js";
import type { PlanTask } from "../task-graph.js";

type Turn = (files: Map<string, string>, prompt: string) => void;

function memory(base: Record<string, string>, script: Record<string, Turn[]>, opts: { concurrent?: boolean } = {}) {
  const files = new Map(Object.entries(base));
  const baseFiles = new Map(Object.entries(base));
  const events: string[] = [];
  const turns: string[] = [];
  const used = new Map<string, number>();
  const saved: { progress?: TaskProgress; inProgress?: string } = {};
  const run = (id: string, prompt: string, kind: string) => {
    turns.push(`${kind}:${id}`);
    const list = script[id] ?? [];
    const i = used.get(id) ?? 0;
    used.set(id, i + 1);
    (list[Math.min(i, list.length - 1)] ?? (() => {}))(files, prompt);
  };
  const changed = () => [...new Set([...files.keys(), ...baseFiles.keys()])].filter(p => files.get(p) !== baseFiles.get(p)).sort();
  const fx: StagedEffects = {
    coderTurn: async (prompt, id) => run(id, prompt, "seq"),
    ...(opts.concurrent ? { concurrentCoderTurn: async (prompt: string, id: string) => run(id, prompt, "par") } : {}),
    verify: async () => "check",
    changedFiles: async () => changed(),
    fingerprint: async (paths) => Object.fromEntries(paths.map(p => [p, files.has(p) ? `h:${files.get(p)}` : null])),
    emit: async (type, message) => { events.push(`${type}:${message}`); },
    save: async (progress, inProgress) => { saved.progress = JSON.parse(JSON.stringify(progress)); saved.inProgress = inProgress; },
  };
  return { files, events, turns, saved, fx, changed };
}

const write = (path: string, content: string): Turn => (files) => { files.set(path, content); };
const all = (...turns: Turn[]): Turn => (files, prompt) => { for (const t of turns) t(files, prompt); };

/** Every task recorded as verified still has each deliverable changed from the base: the invariant the staged phase hands to verification and review. */
function expectVerifiedDeliverablesPresent(tasks: PlanTask[], progress: TaskProgress, changed: string[]) {
  for (const t of tasks) if (progress[t.id]) for (const d of t.deliverables) expect(changed, `${t.id} is recorded verified but ${d} is unchanged`).toContain(d);
}

describe("verified upstream work is not lost to a later task", () => {
  const WAVE: PlanTask[] = [
    { id: "T1", title: "lib", dependsOn: [], deliverables: ["lib.js"], acceptance: ["lib() returns 1"] },
    { id: "T2", title: "b", dependsOn: ["T1"], deliverables: ["b.js"], acceptance: ["b() returns lib() + 1"] },
    { id: "T3", title: "c", dependsOn: ["T1"], deliverables: ["c.js"], acceptance: ["c() returns lib() + 2"] },
  ];

  it("does not trust a parallel wave that restored a verified upstream file to its base content", async () => {
    const m = memory({ "lib.js": "base\n" }, {
      T1: [write("lib.js", "v1\n")],
      // The concurrent T2 session writes b.js and also restores lib.js to the base (e.g. `git checkout lib.js`); its sequential redo is careful.
      T2: [all(write("b.js", "b\n"), write("lib.js", "base\n")), write("b.js", "b\n")],
      T3: [write("c.js", "c\n")],
    }, { concurrent: true });
    const progress = await runStagedTasks(WAVE, {}, m.fx, { parallel: 2 });
    expect(m.events.some(e => e.startsWith("wave-ownership:") && e.includes("lib.js"))).toBe(true);
    expect(Object.keys(progress).sort()).toEqual(["T1", "T2", "T3"]);
    expectVerifiedDeliverablesPresent(WAVE, progress, m.changed());
    expect(m.files.get("lib.js")).toBe("v1\n");
  });

  it("invalidates and redoes a verified upstream task whose deliverable a later sequential task deleted, instead of re-recording it", async () => {
    const TASKS: PlanTask[] = [
      { id: "T1", title: "lib", dependsOn: [], deliverables: ["lib.js"], acceptance: ["lib() returns 1"] },
      { id: "T2", title: "app", dependsOn: ["T1"], deliverables: ["app.js"], acceptance: ["app() returns lib() + 1"] },
    ];
    const m = memory({}, {
      T1: [write("lib.js", "v1\n")],
      T2: [(files) => { files.set("app.js", "app\n"); files.delete("lib.js"); }],
    });
    const progress = await runStagedTasks(TASKS, {}, m.fx);
    expect(m.events.some(e => e.startsWith("task-invalidated:T1"))).toBe(true);
    expect(Object.keys(progress).sort()).toEqual(["T1", "T2"]);
    expectVerifiedDeliverablesPresent(TASKS, progress, m.changed());
    expect(m.turns).toEqual(["seq:T1", "seq:T2", "seq:T1"]);
  });

  it("is bounded: an upstream deliverable lost again during the redo pass fails the staged phase with evidence", async () => {
    const TASKS: PlanTask[] = [
      { id: "T1", title: "lib", dependsOn: [], deliverables: ["lib.js"], acceptance: ["lib() returns 1"] },
      { id: "T2", title: "app", dependsOn: ["T1"], deliverables: ["app.js"], acceptance: ["app() returns lib() + 1"] },
      { id: "T3", title: "cli", dependsOn: ["T2"], deliverables: ["cli.js"], acceptance: ["cli prints app()"] },
    ];
    const m = memory({}, {
      T1: [write("lib.js", "v1\n")],
      // T2's redo drops lib.js again; T3's first turn deleted both upstream deliverables, invalidating T1 and T2.
      T2: [write("app.js", "app\n"), all(write("app.js", "app\n"), (files) => { files.delete("lib.js"); })],
      T3: [all(write("cli.js", "cli\n"), (files) => { files.delete("lib.js"); files.delete("app.js"); })],
    });
    const failure = await runStagedTasks(TASKS, {}, m.fx).then(() => undefined, (e: unknown) => e);
    expect(failure).toBeInstanceOf(StagedTaskFailure);
    expect((failure as StagedTaskFailure).taskId).toBe("T1");
    expect((failure as StagedTaskFailure).missing).toEqual(["lib.js"]);
    expect(m.turns).toEqual(["seq:T1", "seq:T2", "seq:T3", "seq:T1", "seq:T2"]);
    expect(m.events.some(e => e.startsWith("task-redo-pass:"))).toBe(true);
    // Verified work that was not lost is kept for resume or replanning.
    expect(m.saved.progress?.T3).toBeDefined();
    expect(m.saved.progress?.T1).toBeUndefined();
  });

  it("keeps the existing rule: a later task that legitimately edits an upstream file does not invalidate it", async () => {
    const TASKS: PlanTask[] = [
      { id: "T1", title: "lib", dependsOn: [], deliverables: ["lib.js"], acceptance: ["lib() returns 1"] },
      { id: "T2", title: "app", dependsOn: ["T1"], deliverables: ["app.js"], acceptance: ["app() returns lib() + 1"] },
    ];
    const m = memory({}, { T1: [write("lib.js", "v1\n")], T2: [all(write("app.js", "app\n"), write("lib.js", "v1 + export\n"))] });
    const progress = await runStagedTasks(TASKS, {}, m.fx);
    expect(m.events.some(e => e.startsWith("task-invalidated:"))).toBe(false);
    expect(m.turns).toEqual(["seq:T1", "seq:T2"]);
    expect(progress.T1!.fingerprints["lib.js"]).toBe("h:v1 + export\n");
  });
});
