/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:36:
 * Parallel waves (staged-tasks.ts) against a real Git repository with real `node --test` verification and a scripted coder whose turns take real time.
 * Pins: the independent tasks of a wave run concurrently (bounded by `parallel`) and are told which files the concurrent tasks own; one verification covers a wave; dependents start only after the wave is verified; a wave that changes files outside its deliverables is redone sequentially; a deliverable still missing fails that task; a failed concurrent turn propagates.
 * Also the comparative evaluation (sequential staged vs parallel waves) quoted in the PR.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConcurrentSessionFault, runStagedTasks, StagedTaskFailure, type StagedEffects, type TaskProgress } from "../staged-tasks.js";
import { executionWaves, type PlanTask } from "../task-graph.js";

/** errors -> {model, store, format} -> api: waves T1 | T2+T3+T4 | T5. */
const TASKS: PlanTask[] = [
  { id: "T1", title: "errors", dependsOn: [], deliverables: ["shared/errors.js", "shared/errors.test.js"], acceptance: ["new AppError('x').code returns 'APP'"] },
  { id: "T2", title: "model", dependsOn: ["T1"], deliverables: ["core/model.js", "core/model.test.js"], acceptance: ["user('') throws AppError"] },
  { id: "T3", title: "store", dependsOn: ["T1"], deliverables: ["db/store.js", "db/store.test.js"], acceptance: ["get('x') of an unknown id throws AppError"] },
  { id: "T4", title: "format", dependsOn: ["T1"], deliverables: ["core/format.js", "core/format.test.js"], acceptance: ["label({ name: 'a' }) returns 'User a'"] },
  { id: "T5", title: "api", dependsOn: ["T2", "T3", "T4"], deliverables: ["api/users.js", "api/users.test.js"], acceptance: ["handle({ name: '' }) returns status 400 and handle({ name: 'a' }) returns body 'User a'"] },
];

function content(path: string): string {
  const t = (body: string) => `const test = require('node:test');\nconst assert = require('node:assert');\n${body}\n`;
  switch (path) {
    case "shared/errors.js": return "class AppError extends Error { get code() { return 'APP'; } }\nmodule.exports = { AppError };\n";
    case "shared/errors.test.js": return t("const { AppError } = require('./errors');\ntest('code', () => assert.equal(new AppError('x').code, 'APP'));");
    case "core/model.js": return "const { AppError } = require('../shared/errors');\nexports.user = (name) => { if (!name) throw new AppError('name'); return { name }; };\n";
    case "core/model.test.js": return t("const { user } = require('./model');\ntest('empty', () => assert.throws(() => user(''), (e) => e.code === 'APP'));");
    case "db/store.js": return "const { AppError } = require('../shared/errors');\nconst rows = new Map();\nexports.get = (id) => { if (!rows.has(id)) throw new AppError('missing'); return rows.get(id); };\n";
    case "db/store.test.js": return t("const { get } = require('./store');\ntest('unknown', () => assert.throws(() => get('x'), (e) => e.code === 'APP'));");
    case "core/format.js": return "exports.label = (u) => `User ${u.name}`;\n";
    case "core/format.test.js": return t("const { label } = require('./format');\ntest('label', () => assert.equal(label({ name: 'a' }), 'User a'));");
    case "api/users.js": return "const { user } = require('../core/model');\nconst { label } = require('../core/format');\nexports.handle = (req) => { try { return { status: 200, body: label(user(req.name)) }; } catch (e) { return { status: e.code === 'APP' ? 400 : 500 }; } };\n";
    case "api/users.test.js": return t("const { handle } = require('./users');\ntest('api', () => { assert.equal(handle({ name: '' }).status, 400); assert.equal(handle({ name: 'a' }).body, 'User a'); });");
  }
  throw new Error(path);
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-waves-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  return { dir, git };
}

/** Coder turns take `turnMs` of real time (model latency); the coder writes the task's files. Optional faults: a stray file in one task's turn, a skipped deliverable, a provider error. */
function harness(opts: { turnMs?: number; stray?: string; skip?: string; failAt?: string; sessionFaultAt?: string } = {}) {
  const { dir, git } = repo();
  const stats = { coderTurns: 0, verifications: 0, active: 0, maxActive: 0 };
  const events: string[] = [];
  const prompts = new Map<string, string>();
  const saved: { progress?: TaskProgress; inProgress?: string } = {};
  const write = (path: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content(path)); };
  let strayDone = false;
  const turn = async (prompt: string, id: string, repair: boolean) => {
    stats.coderTurns++;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    try {
      if (!repair) prompts.set(id, prompt);
      await new Promise(r => setTimeout(r, opts.turnMs ?? 0));
      if (opts.failAt === id) throw new Error("coder model error: overloaded");
      for (const p of TASKS.find(t => t.id === id)!.deliverables) if (!(opts.skip === p)) write(p);
      if (opts.stray === id && !strayDone) { strayDone = true; writeFileSync(join(dir, "notes.txt"), "scratch\n"); }
    } finally { stats.active--; }
  };
  const fx: StagedEffects = {
    coderTurn: async (prompt, id) => {
      // A sequential redo after a stray file removes it, as a careful coder would.
      if (existsSync(join(dir, "notes.txt"))) execFileSync("rm", ["notes.txt"], { cwd: dir });
      await turn(prompt, id, prompt.includes("is not complete"));
    },
    concurrentCoderTurn: async (prompt, id) => {
      if (opts.sessionFaultAt === id) { stats.coderTurns++; throw new ConcurrentSessionFault("coder model error: invalid worker command"); }
      return turn(prompt, id, false);
    },
    verify: async (id) => {
      stats.verifications++;
      if (spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 60_000 }).status === 0) return "node --test";
      throw new Error(`verification still failing after 0 repair attempts at ${id}`);
    },
    changedFiles: async () => { git("add", "-A"); return git("diff", "--cached", "--name-only", "HEAD").split("\n").filter(Boolean); },
    fingerprint: async (paths) => Object.fromEntries(paths.map(p => [p, existsSync(join(dir, p)) ? createHash("sha256").update(readFileSync(join(dir, p))).digest("hex") : null])),
    emit: async (type, message) => { events.push(`${type}:${message}`); },
    save: async (progress, inProgress) => { saved.progress = JSON.parse(JSON.stringify(progress)); saved.inProgress = inProgress; },
  };
  const finalTestsPass = () => spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 60_000 }).status === 0;
  return { dir, stats, events, prompts, saved, fx, finalTestsPass };
}

describe("parallel waves", () => {
  it("runs a wave's independent tasks concurrently, verifies the wave once, and starts dependents only after it", async () => {
    expect(executionWaves(TASKS)).toEqual([["T1"], ["T2", "T3", "T4"], ["T5"]]);
    const h = harness({ turnMs: 50 });
    const progress = await runStagedTasks(TASKS, {}, h.fx, { parallel: 3, verifyCommand: "node --test" });
    expect(Object.keys(progress).sort()).toEqual(["T1", "T2", "T3", "T4", "T5"]);
    expect(h.stats.maxActive).toBe(3);
    expect(h.stats.verifications).toBe(3);
    expect(h.events.filter(e => e.startsWith("wave-start:"))).toEqual(["wave-start:T2+T3+T4: 3 independent tasks, at most 3 concurrent coder turns"]);
    const order = h.events.filter(e => /^(task-start|task-verified|wave-start):/.test(e)).map(e => e.replace(/^(task-\w+|wave-start):(T[\dT+]+).*/, "$1 $2"));
    expect(order).toEqual(["task-start T1", "task-verified T1", "wave-start T2+T3+T4", "task-verified T2", "task-verified T3", "task-verified T4", "task-start T5", "task-verified T5"]);
    // Each concurrent task is told the other tasks' files are off-limits.
    expect(h.prompts.get("T3")).toContain("Concurrent tasks");
    expect(h.prompts.get("T3")).toContain("- T2 model: core/model.js, core/model.test.js");
    expect(h.prompts.get("T3")).toContain("- T4 format: core/format.js, core/format.test.js");
    expect(h.prompts.get("T3")).not.toContain("- T3 store: db/store.js");
    expect(h.finalTestsPass()).toBe(true);
  }, 120_000);

  it("bounds concurrency by `parallel`, and keeps the exact sequential path without it", async () => {
    const two = harness();
    await runStagedTasks(TASKS, {}, two.fx, { parallel: 2 });
    expect(two.stats.maxActive).toBe(2);
    expect(two.stats.verifications).toBe(3);
    const seq = harness();
    await runStagedTasks(TASKS, {}, seq.fx, {});
    expect(seq.stats.maxActive).toBe(1);
    expect(seq.stats.verifications).toBe(5);
    expect(seq.events.some(e => e.startsWith("wave-start:"))).toBe(false);
  }, 120_000);

  it("redoes a wave task by task when its concurrent turns changed a file outside the wave's deliverables", async () => {
    const h = harness({ stray: "T3" });
    const progress = await runStagedTasks(TASKS, {}, h.fx, { parallel: 3 });
    expect(h.events.some(e => e.startsWith("wave-ownership:T2+T3+T4 changed notes.txt"))).toBe(true);
    expect(Object.keys(progress)).toHaveLength(5);
    // T1, the three concurrent turns, the three sequential redos, T5.
    expect(h.stats.coderTurns).toBe(8);
    expect(existsSync(join(h.dir, "notes.txt"))).toBe(false);
    expect(h.finalTestsPass()).toBe(true);
  }, 120_000);

  it("fails the task whose deliverable is still missing after its repair, keeping the verified ones", async () => {
    const h = harness({ skip: "core/format.test.js" });
    const error = await runStagedTasks(TASKS, {}, h.fx, { parallel: 3 }).catch(e => e);
    expect(error).toBeInstanceOf(StagedTaskFailure);
    expect(error.taskId).toBe("T4");
    expect(Object.keys(h.saved.progress!).sort()).toEqual(["T1", "T2", "T3"]);
  }, 120_000);

  it("propagates a failed concurrent turn after the wave's other turns settle", async () => {
    const h = harness({ failAt: "T3", turnMs: 20 });
    await expect(runStagedTasks(TASKS, {}, h.fx, { parallel: 3 })).rejects.toThrow("coder model error");
    expect(h.saved.inProgress).toBe("T2+T3+T4");
    expect(Object.keys(h.saved.progress!)).toEqual(["T1"]);
    expect(h.stats.active).toBe(0);
  }, 120_000);

  // FNXC:AutonomousRunIntegration 2026-12-23-19:10: a session-level fault in one concurrent session is recovered on the sequential path (where the controller replaces poisoned sessions), not propagated as a run failure.
  it("redoes a wave sequentially when a concurrent session hits a session-level fault", async () => {
    const h = harness({ sessionFaultAt: "T3", turnMs: 20 });
    const progress = await runStagedTasks(TASKS, {}, h.fx, { parallel: 3 });
    expect(Object.keys(progress).sort()).toEqual(["T1", "T2", "T3", "T4", "T5"]);
    expect(h.events.filter(e => e.startsWith("wave-session-fault:"))).toEqual(["wave-session-fault:T2+T3+T4: coder model error: invalid worker command; the wave is redone task by task"]);
    expect(h.events.filter(e => /^task-verified:T[234] /.test(e)).every(e => !e.includes("in wave"))).toBe(true);
    expect(h.finalTestsPass()).toBe(true);
  }, 120_000);

  /**
   * Comparative evaluation (quoted in the PR): the same repository and scripted coder, with each coder turn taking 300 ms of real time to stand in for model latency.
   * Sequential staged execution (#125) vs parallel waves with 2 and 3 concurrent turns.
   */
  it("PARALLEL_EVAL: same correctness, fewer verifications, lower wall time", async () => {
    const measure = async (parallel?: number) => {
      const h = harness({ turnMs: 300 });
      const t0 = performance.now();
      const progress = await runStagedTasks(TASKS, {}, h.fx, parallel ? { parallel } : {});
      return { completed: Object.keys(progress).length === 5, correct: h.finalTestsPass(), coderTurns: h.stats.coderTurns, verifications: h.stats.verifications, maxConcurrent: h.stats.maxActive, ms: Math.round(performance.now() - t0) };
    };
    const sequential = await measure();
    const parallel2 = await measure(2);
    const parallel3 = await measure(3);
    console.log("PARALLEL_EVAL", JSON.stringify({ sequential, parallel2, parallel3 }));
    for (const r of [sequential, parallel2, parallel3]) { expect(r.completed).toBe(true); expect(r.correct).toBe(true); expect(r.coderTurns).toBe(5); }
    expect([sequential.verifications, parallel2.verifications, parallel3.verifications]).toEqual([5, 3, 3]);
    // Coder latency: 5 serial turns vs 4 (T1, two chunks of the wave, T5) vs 3 (T1, one wave, T5).
    expect(parallel3.ms).toBeLessThan(sequential.ms);
    expect(parallel2.ms).toBeLessThan(sequential.ms);
  }, 180_000);
});
