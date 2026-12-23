/**
 * FNXC:AutonomousRunPlanning 2026-12-23-10:14:
 * Evidence-driven replanning (replan.ts) against a real Git repository with real `node --test` verification, a scripted coder and a scripted planner.
 * Pins: a staged task failing with evidence sends only the unverified remainder back to the planner; the revised graph is accepted only when it is valid, keeps every verified task exactly and changes the unverified part; verified tasks are not redone; failures without task evidence are never replanned; the replan cap and the single correction are enforced.
 * Also the comparative evaluation (staged without replanning, restart with a corrected plan, evidence-driven replanning) quoted in the PR.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { replanProblems, replanPrompt, runStagedWithReplanning, type ReplanEffects, type ReplanRecord } from "../replan.js";
import { runStagedTasks, StagedTaskFailure, type TaskProgress } from "../staged-tasks.js";
import type { PlanTask } from "../task-graph.js";

/** The planner's first graph misses a prerequisite: core/model.js validates names with shared/validate.js, which no task owns. */
const INITIAL: PlanTask[] = [
  { id: "T1", title: "shared error type", dependsOn: [], deliverables: ["shared/errors.js", "shared/errors.test.js"], acceptance: ["new AppError('x').code returns 'APP'"] },
  { id: "T2", title: "core model", dependsOn: ["T1"], deliverables: ["core/model.js", "core/model.test.js"], acceptance: ["user('a!') throws AppError"] },
  { id: "T3", title: "api handler", dependsOn: ["T2"], deliverables: ["api/users.js", "api/users.test.js"], acceptance: ["handler returns 400 for an invalid name"] },
];
/** What a planner that read the evidence proposes: a new prerequisite T4 and T2 after it. */
const REVISED: PlanTask[] = [
  INITIAL[0]!,
  { id: "T4", title: "name validation", dependsOn: [], deliverables: ["shared/validate.js", "shared/validate.test.js"], acceptance: ["valid('a!') returns false and valid('ann') returns true"] },
  { ...INITIAL[1]!, dependsOn: ["T1", "T4"] },
  INITIAL[2]!,
];
const FILES = [...new Set([...INITIAL, ...REVISED].flatMap(t => t.deliverables))];

function content(path: string): string {
  const t = (body: string) => `const test = require('node:test');\nconst assert = require('node:assert');\n${body}\n`;
  switch (path) {
    case "shared/errors.js": return "class AppError extends Error { get code() { return 'APP'; } }\nmodule.exports = { AppError };\n";
    case "shared/errors.test.js": return t("const { AppError } = require('./errors');\ntest('code', () => assert.equal(new AppError('x').code, 'APP'));");
    case "shared/validate.js": return "exports.valid = (name) => /^[a-z]+$/.test(name);\n";
    case "shared/validate.test.js": return t("const { valid } = require('./validate');\ntest('valid', () => { assert.equal(valid('a!'), false); assert.equal(valid('ann'), true); });");
    case "core/model.js": return "const { AppError } = require('../shared/errors');\nconst { valid } = require('../shared/validate');\nexports.user = (name) => { if (!valid(name)) throw new AppError('name'); return { name }; };\n";
    case "core/model.test.js": return t("const { user } = require('./model');\ntest('invalid', () => assert.throws(() => user('a!'), (e) => e.code === 'APP'));");
    case "api/users.js": return "const { user } = require('../core/model');\nexports.handle = (req) => { try { return { status: 201, body: user(req.name) }; } catch (e) { return { status: e.code === 'APP' ? 400 : 500 }; } };\n";
    case "api/users.test.js": return t("const { handle } = require('./users');\ntest('400', () => assert.equal(handle({ name: 'a!' }).status, 400));");
  }
  throw new Error(path);
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-replan-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  return { dir, git };
}

class VerifyExhausted extends Error {
  constructor(readonly output: string) { super("verification still failing after 2 repair attempts: node --test"); }
}

/** Scripted coder: it writes exactly the files the current task owns (it does not create files no task owns), so a missing prerequisite cannot be repaired away. */
function harness(dir: string, git: (...a: string[]) => string) {
  const stats = { coderTurns: 0, plannerTurns: 0, verifications: 0, writes: [] as string[] };
  const events: string[] = [];
  const saved: { progress?: TaskProgress; inProgress?: string; tasks?: PlanTask[]; records: ReplanRecord[] } = { records: [] };
  let graph: PlanTask[] = INITIAL;
  const write = (path: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content(path)); stats.writes.push(path); };
  const owned = (id: string) => graph.find(t => t.id === id)!.deliverables;
  const run = () => { stats.verifications++; return spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 60_000 }); };
  const fx = (planner: (prompt: string) => string, opts: { providerErrorAt?: string } = {}): ReplanEffects => ({
    coderTurn: async (_prompt, id) => {
      if (opts.providerErrorAt === id) throw new Error("coder model error: overloaded");
      stats.coderTurns++;
      for (const p of owned(id)) write(p);
    },
    verify: async (id) => {
      for (let repair = 0; ; repair++) {
        const r = run();
        if (r.status === 0) return "node --test";
        if (repair >= 2) throw new VerifyExhausted(`${r.stdout}${r.stderr}`.slice(-3000));
        stats.coderTurns++;
        for (const p of owned(id)) write(p);
      }
    },
    changedFiles: async () => { git("add", "-A"); return git("diff", "--cached", "--name-only", "HEAD").split("\n").filter(Boolean); },
    fingerprint: async (paths) => Object.fromEntries(paths.map(p => [p, existsSync(join(dir, p)) ? createHash("sha256").update(readFileSync(join(dir, p))).digest("hex") : null])),
    emit: async (type, message) => { events.push(`${type}:${message}`); },
    save: async (progress, inProgress) => { saved.progress = JSON.parse(JSON.stringify(progress)); saved.inProgress = inProgress; },
    plannerTurn: async (prompt) => { stats.plannerTurns++; return planner(prompt); },
    extract: (text) => { try { return JSON.parse(text); } catch { return undefined; } },
    evidenceFor: async (error) => error instanceof VerifyExhausted ? `${error.message}\n${error.output}` : error instanceof StagedTaskFailure ? `missing ${error.missing.join(", ")}` : undefined,
    saveReplan: async (tasks, record) => { graph = tasks; saved.tasks = tasks; saved.records.push(record); },
  });
  return { stats, events, saved, fx, setGraph: (g: PlanTask[]) => { graph = g; } };
}

const json = (tasks: PlanTask[]) => JSON.stringify({ tasks });

describe("evidence-driven replanning", () => {
  it("replans the unverified remainder from execution evidence, keeps verified work and completes", async () => {
    const { dir, git } = repo();
    const h = harness(dir, git);
    const prompts: string[] = [];
    const result = await runStagedWithReplanning(INITIAL, {}, h.fx((p) => { prompts.push(p); return json(REVISED); }), { maxReplans: 1, files: FILES, verifyCommand: "node --test" });
    expect(result.replans).toBe(1);
    expect(result.tasks.map(t => t.id)).toEqual(["T1", "T4", "T2", "T3"]);
    expect(Object.keys(result.progress).sort()).toEqual(["T1", "T2", "T3", "T4"]);
    // The planner saw the controller's evidence (the failing command output) and T1 as frozen.
    expect(prompts[0]).toContain("Cannot find module '../shared/validate'");
    expect(prompts[0]).toContain("Verified tasks (already implemented and verified; keep each exactly");
    expect(h.saved.records[0]).toMatchObject({ failedTask: "T2", preserved: ["T1"], before: ["T1", "T2", "T3"], after: ["T1", "T4", "T2", "T3"] });
    // T1 was verified before the failure and is preserved, not redone.
    expect(h.stats.writes.filter(p => p === "shared/errors.js")).toHaveLength(1);
    expect(h.events.some(e => e.startsWith("task-preserved:T1"))).toBe(true);
    expect(h.events.some(e => e.startsWith("replan-accepted:"))).toBe(true);
  }, 120_000);

  it("rejects revisions that change verified work, repeat the failed graph or break the graph, with one correction", () => {
    const progress: TaskProgress = { T1: { status: "verified", fingerprints: {}, turns: 1 } };
    expect(replanProblems(INITIAL, progress, REVISED, FILES).problems).toEqual([]);
    const changed = REVISED.map(t => t.id === "T1" ? { ...t, deliverables: ["shared/errors.js"] } : t);
    expect(replanProblems(INITIAL, progress, changed, FILES).problems).toContain("verified task T1 was changed; keep its deliverables, dependsOn and acceptance exactly as before");
    expect(replanProblems(INITIAL, progress, REVISED.filter(t => t.id !== "T1").map(t => ({ ...t, dependsOn: t.dependsOn.filter(d => d !== "T1") })), FILES).problems).toContain("verified task T1 was removed; keep it unchanged");
    expect(replanProblems(INITIAL, progress, INITIAL, FILES).problems).toContain("the unverified tasks are unchanged; revise them to address the evidence");
    const cyclic = REVISED.map(t => t.id === "T4" ? { ...t, dependsOn: ["T2"] } : t);
    expect(replanProblems(INITIAL, progress, cyclic, FILES).problems.some(p => p.startsWith("circular dependency"))).toBe(true);
    expect(replanProblems(INITIAL, progress, REVISED, FILES.filter(f => f !== "shared/validate.js")).problems).toContain("T4 deliverable shared/validate.js is not listed in files");
    expect(replanProblems(INITIAL, progress, undefined, FILES).problems).toEqual(["return the complete task graph in \"tasks\""]);
    expect(replanPrompt(INITIAL, progress, { taskId: "T2", evidence: "boom" }, "")).toContain("Unverified tasks to revise");
  });

  it("uses one correction for an unacceptable revision, and keeps the original failure when the correction is also unacceptable", async () => {
    {
      const { dir, git } = repo();
      const h = harness(dir, git);
      const replies = [json(INITIAL), json(REVISED)];
      const result = await runStagedWithReplanning(INITIAL, {}, h.fx(() => replies.shift()!), { maxReplans: 1, files: FILES });
      expect(h.stats.plannerTurns).toBe(2);
      expect(h.events.some(e => e.startsWith("replan-correction:"))).toBe(true);
      expect(Object.keys(result.progress)).toHaveLength(4);
    }
    {
      const { dir, git } = repo();
      const h = harness(dir, git);
      await expect(runStagedWithReplanning(INITIAL, {}, h.fx(() => json(INITIAL)), { maxReplans: 1, files: FILES })).rejects.toBeInstanceOf(VerifyExhausted);
      expect(h.stats.plannerTurns).toBe(2);
      expect(h.events.some(e => e.startsWith("replan-rejected:"))).toBe(true);
      expect(Object.keys(h.saved.progress!)).toEqual(["T1"]);
    }
  }, 120_000);

  it("never replans a failure without task evidence, and stops at the replan cap", async () => {
    {
      const { dir, git } = repo();
      const h = harness(dir, git);
      await expect(runStagedWithReplanning(INITIAL, {}, h.fx(() => json(REVISED), { providerErrorAt: "T2" }), { maxReplans: 3, files: FILES })).rejects.toThrow("coder model error");
      expect(h.stats.plannerTurns).toBe(0);
    }
    {
      const { dir, git } = repo();
      const h = harness(dir, git);
      await expect(runStagedWithReplanning(INITIAL, {}, h.fx(() => json(REVISED)), { maxReplans: 1, done: 1, files: FILES })).rejects.toBeInstanceOf(VerifyExhausted);
      expect(h.stats.plannerTurns).toBe(0);
      expect(h.events.some(e => e.startsWith("replan-exhausted:"))).toBe(true);
    }
  }, 120_000);

  /**
   * Comparative evaluation (quoted in the PR). The same repository, plan defect and scripted models:
   * - staged: increment 3 without replanning: the run fails at T2 and needs an operator;
   * - restart: an operator fixes the plan and starts a new run from scratch (the work so far is discarded);
   * - replan: this increment.
   */
  it("REPLAN_EVAL: completes without an operator and without redoing verified work", async () => {
    const measure = async (mode: "staged" | "restart" | "replan") => {
      const { dir, git } = repo();
      const h = harness(dir, git);
      const t0 = performance.now();
      let completed = false;
      try {
        if (mode === "replan") { await runStagedWithReplanning(INITIAL, {}, h.fx(() => json(REVISED)), { maxReplans: 1, files: FILES }); completed = true; }
        else {
          await runStagedTasks(INITIAL, {}, h.fx(() => ""), {}).catch(async (e) => {
            if (mode === "staged") throw e;
            // Operator restart: discard the workspace and run the corrected plan from scratch.
            git("reset", "-q", "--hard", "HEAD"); git("clean", "-qfd");
            h.setGraph(REVISED);
            await runStagedTasks(REVISED, {}, h.fx(() => ""), {});
          });
          completed = true;
        }
      } catch { /* the failure is the measured outcome */ }
      const verifiedRedone = h.stats.writes.filter(p => p === "shared/errors.js").length - 1;
      return { completed, coderTurns: h.stats.coderTurns, plannerTurns: h.stats.plannerTurns, verifications: h.stats.verifications, verifiedRedone, operator: mode === "replan" ? 0 : 1, ms: Math.round(performance.now() - t0) };
    };
    const staged = await measure("staged");
    const restart = await measure("restart");
    const replan = await measure("replan");
    console.log("REPLAN_EVAL", JSON.stringify({ staged, restart, replan }));
    expect(staged.completed).toBe(false);
    expect(restart.completed).toBe(true);
    expect(replan.completed).toBe(true);
    expect(replan.verifiedRedone).toBe(0);
    expect(restart.verifiedRedone).toBe(1);
    expect(replan.operator).toBe(0);
    expect(replan.plannerTurns).toBe(1);
  }, 180_000);
});
