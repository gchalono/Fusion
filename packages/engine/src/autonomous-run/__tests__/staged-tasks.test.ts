/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
 * Staged task execution (staged-tasks.ts) against a real Git repository with real `node --test` verification and a scripted coder.
 * Pins: dependency order; no downstream task starts before its upstream is verified; downstream prompts name the verified upstream; a missing deliverable gets one repair then fails; completed tasks are preserved across a failure and resume; a task whose files changed after verification is redone; a legitimate downstream edit of an upstream file does not invalidate it.
 * Also the comparative evaluation (single whole-plan turn vs staged) quoted in the PR.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runStagedTasks, StagedTaskFailure, taskPrompt, type StagedEffects, type TaskProgress } from "../staged-tasks.js";
import type { PlanTask } from "../task-graph.js";

const TASKS: PlanTask[] = [
  { id: "T1", title: "shared error type", dependsOn: [], deliverables: ["shared/errors.js", "shared/errors.test.js"], acceptance: ["new AppError('x').code returns 'APP'"] },
  { id: "T2", title: "core model", dependsOn: ["T1"], deliverables: ["core/model.js", "core/model.test.js"], acceptance: ["user('') throws AppError"] },
  { id: "T3", title: "db store", dependsOn: ["T1"], deliverables: ["db/store.js", "db/store.test.js"], acceptance: ["get of an unknown id throws AppError"] },
  { id: "T4", title: "api handler", dependsOn: ["T2", "T3"], deliverables: ["api/users.js", "api/users.test.js"], acceptance: ["handler returns 400 for an empty name"] },
];

/** File contents written by a correct implementation; `iface` is the error class name the file's author saw in shared/errors.js. */
function content(path: string, iface: string, defect: boolean): string {
  const t = (body: string) => `const test = require('node:test');\nconst assert = require('node:assert');\n${body}\n`;
  switch (path) {
    case "shared/errors.js": return defect ? "class AppErr extends Error { get code() { return 'APP'; } }\nmodule.exports = { AppErr };\n" : "class AppError extends Error { get code() { return 'APP'; } }\nmodule.exports = { AppError };\n";
    case "shared/errors.test.js": return t("const { AppError } = require('./errors');\ntest('code', () => assert.equal(new AppError('x').code, 'APP'));");
    case "core/model.js": return `const { ${iface} } = require('../shared/errors');\nexports.user = (name) => { if (!name) throw new ${iface}('name'); return { name }; };\n`;
    case "core/model.test.js": return t(`const { user } = require('./model');\ntest('empty', () => assert.throws(() => user(''), (e) => e.code === 'APP'));`);
    case "db/store.js": return `const { ${iface} } = require('../shared/errors');\nconst rows = new Map();\nexports.get = (id) => { if (!rows.has(id)) throw new ${iface}('missing'); return rows.get(id); };\n`;
    case "db/store.test.js": return t(`const { get } = require('./store');\ntest('unknown', () => assert.throws(() => get('x'), (e) => e.code === 'APP'));`);
    case "api/users.js": return `const { user } = require('../core/model');\nexports.handle = (req) => { try { return { status: 201, body: user(req.name) }; } catch (e) { return { status: e.code === 'APP' ? 400 : 500 }; } };\n`;
    case "api/users.test.js": return t(`const { handle } = require('./users');\ntest('400', () => assert.equal(handle({ name: '' }).status, 400));`);
  }
  throw new Error(path);
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-staged-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  return { dir, git };
}

/**
 * Scripted coder with an explicit fault model: the first write of shared/errors.js exports the wrong name (AppErr). Any file written while that defect is on disk adopts the wrong interface (it consumed unverified upstream).
 * A repair turn fixes the upstream defect and rewrites every file that used the wrong interface; `rework` counts those downstream rewrites.
 */
function scriptedCoder(dir: string) {
  const stats = { turns: 0, rework: 0, written: [] as string[] };
  let errorsWritten = false;
  const iface = () => (readFileSync(join(dir, "shared/errors.js"), "utf8").includes("AppErr ") ? "AppErr" : "AppError");
  const write = (path: string) => {
    const defect = path === "shared/errors.js" && !errorsWritten;
    if (path === "shared/errors.js") errorsWritten = true;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content(path, existsSync(join(dir, "shared/errors.js")) ? iface() : "AppError", defect));
    stats.written.push(path);
  };
  const implement = (paths: string[]) => { stats.turns++; for (const p of paths) write(p); };
  const repair = () => {
    stats.turns++;
    write("shared/errors.js");
    for (const p of ["core/model.js", "db/store.js"]) if (existsSync(join(dir, p)) && readFileSync(join(dir, p), "utf8").includes("AppErr")) { write(p); stats.rework++; }
  };
  return { stats, implement, repair };
}

const verifyIn = (dir: string) => spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 60_000 }).status === 0;

function effects(dir: string, git: (...a: string[]) => string, coder: ReturnType<typeof scriptedCoder>, events: string[], saved: { progress?: TaskProgress; inProgress?: string }, opts: { crashAt?: string } = {}): StagedEffects {
  return {
    coderTurn: async (_prompt, id) => {
      if (opts.crashAt === id) throw new Error(`crash during ${id}`);
      coder.implement(TASKS.find(t => t.id === id)!.deliverables);
    },
    verify: async (id) => {
      for (let i = 0; i < 3; i++) { if (verifyIn(dir)) return "node --test"; events.push(`repair:${id}`); coder.repair(); }
      throw new Error(`verification still failing after 3 repairs at ${id}`);
    },
    changedFiles: async () => { git("add", "-A"); return git("diff", "--cached", "--name-only", "HEAD").split("\n").filter(Boolean); },
    fingerprint: async (paths) => Object.fromEntries(paths.map(p => [p, existsSync(join(dir, p)) ? createHash("sha256").update(readFileSync(join(dir, p))).digest("hex") : null])),
    emit: async (type, message) => { events.push(`${type}:${message}`); },
    save: async (progress, inProgress) => { saved.progress = JSON.parse(JSON.stringify(progress)); saved.inProgress = inProgress; },
  };
}

describe("staged task execution", () => {
  it("verifies each task before any dependent starts, in dependency order, and names the verified upstream", async () => {
    const { dir, git } = repo();
    const coder = scriptedCoder(dir);
    const events: string[] = [];
    const saved: { progress?: TaskProgress } = {};
    const progress = await runStagedTasks(TASKS, {}, effects(dir, git, coder, events, saved), { verifyCommand: "node --test" });
    expect(Object.keys(progress)).toEqual(["T1", "T2", "T3", "T4"]);
    const order = events.filter(e => /^(task-start|task-verified):/.test(e)).map(e => e.replace(/^(task-\w+):(T\d).*/, "$1 $2"));
    expect(order).toEqual(["task-start T1", "task-verified T1", "task-start T2", "task-verified T2", "task-start T3", "task-verified T3", "task-start T4", "task-verified T4"]);
    // The T1 defect was caught at T1's own verification, before any downstream file existed: no downstream rework.
    expect(events.filter(e => e.startsWith("repair:"))).toEqual(["repair:T1"]);
    expect(coder.stats.rework).toBe(0);
    expect(progress.T1!.fingerprints["shared/errors.js"]).toMatch(/^[a-f0-9]{64}$/);
    const prompt = taskPrompt(TASKS, "T4", progress, "node --test");
    expect(prompt).toContain("Verified upstream work you build on");
    expect(prompt).toContain("- T1 shared error type: shared/errors.js, shared/errors.test.js");
    expect(prompt).toContain("- T2 core model");
    expect(prompt).toContain("- T3 db store");
    expect(taskPrompt(TASKS, "T1", {}, undefined)).toContain("Later tasks (do not start them");
  }, 120_000);

  it("keeps verified tasks across a failure and resumes at the failed task without redoing them", async () => {
    const { dir, git } = repo();
    const coder = scriptedCoder(dir);
    const events: string[] = [];
    const saved: { progress?: TaskProgress; inProgress?: string } = {};
    await expect(runStagedTasks(TASKS, {}, effects(dir, git, coder, events, saved, { crashAt: "T3" }))).rejects.toThrow("crash during T3");
    expect(Object.keys(saved.progress!)).toEqual(["T1", "T2"]);
    expect(saved.inProgress).toBe("T3");
    const turnsBefore = coder.stats.turns;
    const resumed: string[] = [];
    const final = await runStagedTasks(TASKS, saved.progress!, effects(dir, git, coder, resumed, saved), { resumeTask: "T3" });
    expect(resumed.filter(e => e.startsWith("task-preserved:")).map(e => e.slice(15, 17))).toEqual(["T1", "T2"]);
    expect(resumed.filter(e => e.startsWith("task-start:")).map(e => e.slice(11, 13))).toEqual(["T3", "T4"]);
    expect(coder.stats.turns - turnsBefore).toBe(2);
    expect(Object.keys(final)).toEqual(["T1", "T2", "T3", "T4"]);
  }, 120_000);

  it("redoes a verified task whose files changed afterwards, but not one a later verified task legitimately edited", async () => {
    const { dir, git } = repo();
    const coder = scriptedCoder(dir);
    const saved: { progress?: TaskProgress } = {};
    const tasks = TASKS.slice(0, 2);
    const first = await runStagedTasks(tasks, {}, effects(dir, git, coder, [], saved));
    // Out-of-band edit after verification: T2 is invalidated, T1 kept.
    writeFileSync(join(dir, "core/model.js"), readFileSync(join(dir, "core/model.js"), "utf8") + "// edited\n");
    const events: string[] = [];
    await runStagedTasks(tasks, first, effects(dir, git, coder, events, saved));
    expect(events.filter(e => /^task-(preserved|invalidated):/.test(e)).map(e => e.slice(0, e.indexOf(" ")))).toEqual(["task-preserved:T1", "task-invalidated:T2"]);
    // A downstream verified edit of an upstream file refreshes the upstream fingerprint instead of invalidating it.
    const progress: TaskProgress = JSON.parse(JSON.stringify(saved.progress));
    const before = progress.T1!.fingerprints["shared/errors.js"];
    const editor: PlanTask[] = [tasks[0]!, { ...tasks[1]!, id: "T2", deliverables: ["core/model.js", "core/model.test.js"] }, { id: "T3", title: "touch errors", dependsOn: ["T2"], deliverables: ["shared/errors.js"], acceptance: ["AppError keeps code 'APP'"] }];
    const fx = effects(dir, git, coder, [], saved);
    fx.coderTurn = async () => { writeFileSync(join(dir, "shared/errors.js"), readFileSync(join(dir, "shared/errors.js"), "utf8") + "// documented\n"); };
    const after = await runStagedTasks(editor, progress, fx);
    expect(after.T1!.fingerprints["shared/errors.js"]).not.toBe(before);
    const again: string[] = [];
    await runStagedTasks(editor, after, effects(dir, git, coder, again, saved));
    expect(again.filter(e => e.startsWith("task-preserved:")).length).toBe(3);
  }, 120_000);

  it("gives a missing deliverable one repair turn, then fails with the verified tasks kept", async () => {
    const { dir, git } = repo();
    const coder = scriptedCoder(dir);
    const saved: { progress?: TaskProgress } = {};
    const fx = effects(dir, git, coder, [], saved);
    const lazy = new Set(["T2"]);
    fx.coderTurn = async (_p, id) => { if (!lazy.has(id)) coder.implement(TASKS.find(t => t.id === id)!.deliverables); };
    const err = await runStagedTasks(TASKS, {}, fx).catch(e => e);
    expect(err).toBeInstanceOf(StagedTaskFailure);
    expect(err.missing).toEqual(["core/model.js", "core/model.test.js"]);
    expect(Object.keys(saved.progress!)).toEqual(["T1"]);
  }, 120_000);
});

describe("comparative evaluation: single whole-plan turn vs staged", () => {
  it("staged catches the upstream defect before downstream work consumes it and preserves verified work on interruption", async () => {
    // Baseline: one coder turn implements every task, then the pipeline verifies and repairs (the current single-turn loop).
    const base = repo();
    const bc = scriptedCoder(base.dir);
    const t0 = performance.now();
    bc.implement(TASKS.flatMap(t => t.deliverables));
    let baseRepairs = 0;
    while (!verifyIn(base.dir) && baseRepairs < 3) { bc.repair(); baseRepairs++; }
    const baseMs = performance.now() - t0;
    const basePassed = verifyIn(base.dir);

    const st = repo();
    const sc = scriptedCoder(st.dir);
    const events: string[] = [];
    const t1 = performance.now();
    await runStagedTasks(TASKS, {}, effects(st.dir, st.git, sc, events, {}));
    const stagedMs = performance.now() - t1;

    // Interruption during T3: the single-turn loop replays its one instruction (all four tasks); staged resumes at T3.
    const ir = repo();
    const ic = scriptedCoder(ir.dir);
    const saved: { progress?: TaskProgress } = {};
    await runStagedTasks(TASKS, {}, effects(ir.dir, ir.git, ic, [], saved, { crashAt: "T3" })).catch(() => undefined);
    const resumeEvents: string[] = [];
    await runStagedTasks(TASKS, saved.progress!, effects(ir.dir, ir.git, ic, resumeEvents, saved), { resumeTask: "T3" });

    const report = {
      tasks: TASKS.length,
      baseline: { passed: basePassed, coderTurns: bc.stats.turns, repairTurns: baseRepairs, downstreamRework: bc.stats.rework, verifications: baseRepairs + 1, ms: Math.round(baseMs) },
      staged: { passed: true, coderTurns: sc.stats.turns, repairTurns: events.filter(e => e.startsWith("repair:")).length, downstreamRework: sc.stats.rework, verifications: sc.stats.turns, ms: Math.round(stagedMs) },
      interruptionAtT3: { baselineTasksInResumedInstruction: TASKS.length, stagedTasksRedone: resumeEvents.filter(e => e.startsWith("task-start:")).length, stagedTasksPreserved: resumeEvents.filter(e => e.startsWith("task-preserved:")).length },
    };
    console.log("STAGED_TASKS_EVAL " + JSON.stringify(report));
    expect(basePassed).toBe(true);
    expect(report.baseline.downstreamRework).toBe(2);
    expect(report.staged.downstreamRework).toBe(0);
    expect(report.interruptionAtT3).toEqual({ baselineTasksInResumedInstruction: 4, stagedTasksRedone: 2, stagedTasksPreserved: 2 });
  }, 180_000);
});
