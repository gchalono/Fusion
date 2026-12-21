/**
 * FNXC:AutonomousRunBudget 2026-12-21-19:16:
 * Codex acceptance F1 and adversarial variants: one live spending guard per run id (same process, another live process, a reused pid, another host), legitimate resume after a crash, fencing of a replaced guard, and actual settlements above their reservation recorded as an explicit overrun that stops the guard and the run.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRoleAgent, emptyUsage, wrapSession } from "../agents.js";
import { BUDGET_OVERRUN, BudgetExceededError, BudgetGuard, BudgetLeaseError, BudgetOverrunError, type BudgetOptions } from "../budget.js";
import { SpendingPolicyError } from "../spending-policy.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { renderReport } from "../report.js";
import { simulateCrash } from "./fixtures/budget-lease.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const pricing = { inputPer1M: 1, outputPer1M: 1, cacheWritePer1M: 1 };
const scratch = (p: string) => mkdtempSync(join(tmpdir(), `fusion-budget-lease-${p}-`));
/** Codex's options: $1 run cap and $1 ledger ceiling at $1 per 1M tokens. */
const codexOptions = (): BudgetOptions => ({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1, ledgerPath: join(scratch("ledger"), "ledger.json"), ledgerCeilingUsd: 1 });
const ledgerRuns = (path: string) => (JSON.parse(readFileSync(path, "utf8")) as { runs: Record<string, { committedUsd: number; pendingUsd: number; overrunUsd?: number; owner?: { pid: number } }> }).runs;
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** A live child process, and its kernel start time, for a lease owner that is not this process. */
function liveChild() {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8");
  const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  return { pid: child.pid!, start, kill: async () => { child.kill("SIGKILL"); await exited; } };
}

function setOwner(path: string, runId: string, owner: Record<string, unknown>): void {
  const ledger = json(path);
  ledger.runs[runId].owner = { ...ledger.runs[runId].owner, ...owner };
  writeFileSync(path, JSON.stringify(ledger));
}

describe("one live spending guard per run id", () => {
  it("Codex F1: a second guard for the same run id is refused, so two $0.750001 reservations cannot both be granted", () => {
    const o = codexOptions();
    const a = new BudgetGuard(o, "same");
    expect(() => new BudgetGuard(o, "same")).toThrow(BudgetLeaseError);
    a.reserve(750000, 1);
    expect(() => a.reserve(750000, 1)).toThrow(/exceeds remaining budget/);
    expect(ledgerRuns(o.ledgerPath!).same!.pendingUsd).toBeCloseTo(0.750001, 9);
  });

  it("refuses the second guard without a ledger too, when both share the run record", () => {
    const runRecordPath = join(scratch("record"), "budget.json");
    const a = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1, runRecordPath }, "r");
    expect(() => new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1, runRecordPath }, "r")).toThrow(BudgetLeaseError);
    a.reserve(750000, 1);
    expect(json(runRecordPath)).toMatchObject({ reservations: 1, owner: { pid: process.pid } });
  });

  it("refuses the second guard when the two share a ledger but write different run records", () => {
    const o = codexOptions();
    new BudgetGuard({ ...o, runRecordPath: join(scratch("r1"), "budget.json") }, "same");
    expect(() => new BudgetGuard({ ...o, runRecordPath: join(scratch("r2"), "budget.json") }, "same")).toThrow(BudgetLeaseError);
  });

  it("refuses the second guard when the same run record is resumed against a different ledger", () => {
    const runRecordPath = join(scratch("record"), "budget.json");
    new BudgetGuard({ ...codexOptions(), runRecordPath }, "same");
    expect(() => new BudgetGuard({ ...codexOptions(), runRecordPath }, "same")).toThrow(BudgetLeaseError);
  });

  it("does not let other run ids share the lease: different runs on one ledger still both construct", () => {
    const o = codexOptions();
    new BudgetGuard(o, "a");
    expect(() => new BudgetGuard(o, "b")).not.toThrow();
  });

  it("refuses while another live process owns the run id, and lets a resume take over once that process is gone", async () => {
    const o = codexOptions();
    const first = new BudgetGuard(o, "same");
    first.reserve(400000, 1);
    const child = liveChild();
    try {
      setOwner(o.ledgerPath!, "same", { pid: child.pid, start: child.start });
      expect(() => new BudgetGuard(o, "same")).toThrow(/live guard \(process \d+/);
    } finally {
      await child.kill();
    }
    const resumed = new BudgetGuard(o, "same");
    // The dead owner's open reservation stays charged at its worst case and still counts against the shared cap.
    expect(resumed.snapshot()).toMatchObject({ pendingUsd: 0 });
    expect(resumed.snapshot().committedUsd).toBeCloseTo(0.400001, 9);
    expect(() => resumed.reserve(750000, 1)).toThrow(/exceeds remaining budget/);
    expect(ledgerRuns(o.ledgerPath!).same!.owner!.pid).toBe(process.pid);
  });

  it("treats a live pid with a different start time as a reused pid, so a crashed owner does not block its resume", async () => {
    const o = codexOptions();
    new BudgetGuard(o, "same");
    const child = liveChild();
    try {
      setOwner(o.ledgerPath!, "same", { pid: child.pid, start: "1" });
      expect(() => new BudgetGuard(o, "same")).not.toThrow();
    } finally {
      await child.kill();
    }
  });

  it("never judges an owner on another host stale", () => {
    const o = codexOptions();
    new BudgetGuard(o, "same");
    setOwner(o.ledgerPath!, "same", { host: `${hostname()}-elsewhere`, pid: 999_999_999 });
    expect(() => new BudgetGuard(o, "same")).toThrow(BudgetLeaseError);
  });

  it("resumes after a crash (owner process gone) with the dead process's spend", () => {
    const o = codexOptions();
    const first = new BudgetGuard(o, "same");
    first.settle({ input: 300000 }, first.reserve(400000, 1).id);
    simulateCrash(o.ledgerPath!, "same");
    const resumed = new BudgetGuard(o, "same");
    expect(resumed.snapshot().committedUsd).toBeCloseTo(0.3, 9);
    expect(resumed.remainingUsd()).toBeCloseTo(0.7, 9);
  });

  it("fences a guard whose lease was replaced: it can neither reserve nor overwrite the new owner's record", () => {
    const o = codexOptions();
    const old = new BudgetGuard(o, "same");
    const open = old.reserve(300000, 1);
    simulateCrash(o.ledgerPath!, "same");
    const successor = new BudgetGuard(o, "same");
    successor.reserve(600000, 1);
    expect(() => old.reserve(1, 1)).toThrow(BudgetLeaseError);
    expect(() => old.settle({ input: 1 }, open.id)).toThrow(BudgetLeaseError);
    // Closing the replaced guard does not release the successor's lease.
    old.close();
    expect(() => new BudgetGuard(o, "same")).toThrow(BudgetLeaseError);
    const entry = ledgerRuns(o.ledgerPath!).same!;
    expect(entry.committedUsd + entry.pendingUsd).toBeCloseTo(0.300001 + 0.600001, 9);
  });

  it("close() releases the lease for a later guard in the same process, keeps the spend, and stops the closed guard", () => {
    const o = codexOptions();
    const a = new BudgetGuard(o, "same");
    a.settle({ input: 200000 }, a.reserve(200000, 1).id);
    a.close();
    a.close();
    expect(() => a.reserve(1, 1)).toThrow(BudgetLeaseError);
    expect(ledgerRuns(o.ledgerPath!).same!.owner).toBeUndefined();
    const b = new BudgetGuard(o, "same");
    expect(b.snapshot().committedUsd).toBeCloseTo(0.2, 9);
  });
});

describe("actual cost above the reservation is an explicit overrun", () => {
  it("Codex F1: settling $1.10 after a $0.75 reservation throws, records the billed $1.10 and a $0.35 overrun, and refuses further reservations", () => {
    const o = codexOptions();
    const a = new BudgetGuard(o, "settle");
    a.reserve(750000, 1);
    let error: unknown;
    try {
      a.settle({ input: 1100000 });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BudgetOverrunError);
    expect((error as BudgetOverrunError).costUsd).toBeCloseTo(1.1, 9);
    expect((error as Error).message).toContain("ceiling exceeded");
    expect(a.snapshot()).toMatchObject({ overruns: 1, settled: 1, pendingUsd: 0 });
    expect(a.snapshot().committedUsd).toBeCloseTo(1.1, 9);
    expect(a.snapshot().overrunUsd).toBeCloseTo(0.349999, 9);
    expect(() => a.reserve(1, 0)).toThrow(BUDGET_OVERRUN);
    const entry = ledgerRuns(o.ledgerPath!).settle!;
    expect(entry.committedUsd).toBeCloseTo(1.1, 9);
    expect(entry.overrunUsd).toBeCloseTo(0.349999, 9);
  });

  it("stops the guard even when the overrun stays within the ceiling", () => {
    const a = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1 }, "r");
    a.reserve(100000, 1);
    expect(() => a.settle({ input: 200000 })).toThrow(BudgetOverrunError);
    expect(a.remainingUsd()).toBeGreaterThan(0.7);
    expect(() => a.reserve(1, 0)).toThrow(BUDGET_OVERRUN);
    expect(a.snapshot().refused).toBe(1);
  });

  it("counts a provider-reported cost above the reservation as an overrun", () => {
    const a = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1 }, "r");
    a.reserve(1000, 1);
    expect(() => a.settle({ input: 10, costUsd: 0.5 })).toThrow(BudgetOverrunError);
  });

  it("does not flag a settlement at or below its reservation, or one without usage", () => {
    const a = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1 }, "r");
    a.reserve(1000, 1);
    expect(a.settle({ input: 1000, output: 1 })).toBeCloseTo(0.001001, 12);
    a.reserve(1000, 1);
    a.settle(undefined);
    expect(a.snapshot().overruns).toBeUndefined();
    expect(() => a.reserve(1000, 1)).not.toThrow();
  });

  it("enforces the shared cap on later runs and on a resume after an overrun", () => {
    const o = { ...codexOptions(), runRecordPath: join(scratch("record"), "budget.json") };
    const a = new BudgetGuard(o, "a");
    a.reserve(750000, 1);
    expect(() => a.settle({ input: 1100000 })).toThrow(BudgetOverrunError);
    const other = new BudgetGuard({ ...o, runRecordPath: join(scratch("record-b"), "budget.json") }, "b");
    expect(other.limitUsd).toBe(0);
    expect(() => other.reserve(1, 0)).toThrow(/exceeds remaining budget/);
    simulateCrash(o.ledgerPath!, "a");
    simulateCrash(o.runRecordPath);
    const resumed = new BudgetGuard(o, "a");
    const before = resumed.snapshot();
    expect(before).toMatchObject({ overruns: 1 });
    // DIAGNOSIS B1: the resumed run is refused by its own prior-overrun latch, which holds whatever capacity remains; the capacity-only refusal is the other run id above.
    expect(() => resumed.reserve(1, 0)).toThrow(BudgetExceededError);
    expect(() => resumed.reserve(1, 0)).toThrow(`${BUDGET_OVERRUN} earlier in this run (prior overrun); no further requests are authorized`);
    expect(resumed.snapshot()).toMatchObject({ committedUsd: before.committedUsd, pendingUsd: 0, reservations: before.reservations, refused: before.refused + 2 });
    expect(json(o.runRecordPath)).toMatchObject({ overruns: 1 });
  });

  it("reports the overrun in report.md", () => {
    const state = {
      version: 1, runId: "r", runDir: "/tmp/r", task: "t", repo: "o/r", createdAt: "", updatedAt: "", phase: "coding", completedPhases: [], verifications: [], reviews: [], filesChanged: [],
      usage: { planner: emptyUsage(), coder: emptyUsage(), reviewer: emptyUsage() }, models: {},
      budget: { limitUsd: 1, committedUsd: 1.1, pendingUsd: 0, reservations: 1, settled: 1, refused: 0, priorLedgerUsd: 0, overruns: 1, overrunUsd: 0.35, maxOutputTokensPerCall: 1, pricing },
    } as unknown as RunState;
    expect(renderReport(state)).toContain("**Overrun:** 1 request(s) cost more than their reservation, $0.350000 above what was reserved; committed spend exceeds this run's limit by $0.100000");
  });
});

type Listener = (event: any) => void;

/** Session double with a payload hook: prompt() sends one request through onPayload, then reports `usage` for it. */
function fakeSession(usage: Record<string, number>) {
  const listeners: Listener[] = [];
  let aborted = 0;
  const agent: any = { onPayload: undefined };
  const session = {
    agent,
    settingsManager: { setCacheWarmingMode: () => {} },
    setAutoCompactionEnabled: () => {},
    subscribe(listener: Listener) {
      listeners.push(listener);
      return () => {};
    },
    async prompt() {
      await agent.onPayload({ input: [{ role: "user", content: "plan" }] }, {});
      listeners.forEach((l) => l({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "{}" }], stopReason: "stop", usage } }));
    },
    abort() {
      aborted++;
    },
    dispose() {},
  };
  return { session: session as any, aborted: () => aborted };
}

describe("an overrun during a turn", () => {
  it("aborts the session and reports the overrun as the turn error, counting the billed cost", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10 }, "r");
    const fake = fakeSession({ input: 1_100_000, output: 0 });
    const agent = wrapSession(fake.session, { role: "planner", cwd: "/tmp", systemPrompt: "", turnTimeoutMs: 1000, maxToolCallsPerTurn: 3, budget });
    const result = await agent.prompt("plan");
    expect(fake.aborted()).toBe(1);
    expect(result.stopReason).toBe("error");
    expect(result.error).toContain(BUDGET_OVERRUN);
    expect(result.failure?.failureClass).toBe("budget");
    expect(agent.usage().costUsd).toBeCloseTo(1.1, 9);
  });
});

describe("the pipeline", () => {
  const run = (runsRoot: string, usage: Record<string, number>, events: string[] = [], fx = valueFixture()) => runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runId: "lease-run",
    runsRoot,
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    budget: { maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10 },
    agentFactory: async (options) => (options.role === "planner" ? wrapSession(fakeSession(usage).session, options) : createRoleAgent(options)),
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });

  it("stops a run whose request overran its reservation as budget_exhausted, records the overrun and releases the lease", async () => {
    const runsRoot = scratch("runs");
    const events: string[] = [];
    const { state, reportPath } = await run(runsRoot, { input: 1_100_000, output: 0 }, events);
    expect(state.outcome).toBe("budget_exhausted");
    expect(state.failureClass).toBe("budget");
    expect(state.failureReason).toContain(BUDGET_OVERRUN);
    expect(state.budget).toMatchObject({ overruns: 1, reservations: 1, settled: 1 });
    expect(state.budget!.committedUsd).toBeCloseTo(1.1, 9);
    expect(events.some((e) => e.startsWith("budget-overrun:"))).toBe(true);
    expect(readFileSync(reportPath, "utf8")).toContain("**Overrun:** 1 request(s)");
    expect(json(join(runsRoot, "lease-run", "budget.json")).owner).toBeUndefined();
    // Prior spend already exceeds the cap, so a resume cannot send anything until the operator raises it.
    expect(resumeDisposition(state).resumable).toBe(true);
    const resumed = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, runRecordPath: join(runsRoot, "lease-run", "budget.json") }, "lease-run");
    expect(() => resumed.reserve(1, 1)).toThrow(`${BUDGET_OVERRUN} earlier in this run (prior overrun)`);
    expect(resumed.snapshot()).toMatchObject({ pendingUsd: 0, reservations: 1 });
    resumed.close();
  });

  it("refuses to start or resume a run id that a live guard owns, without touching its state", async () => {
    const runsRoot = scratch("runs");
    const runDir = join(runsRoot, "lease-run");
    // DIAGNOSIS B2: a live owner is a run that started, so its directory holds the no-ledger binding the pipeline wrote before the first lease.
    mkdirSync(runDir);
    writeFileSync(join(runDir, "ledger-binding.json"), JSON.stringify({ ledger: null }), { mode: 0o600 });
    const holder = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, runRecordPath: join(runDir, "budget.json") }, "lease-run");
    const record = readFileSync(join(runDir, "budget.json"), "utf8");
    await expect(run(runsRoot, { input: 1, output: 1 })).rejects.toThrow(BudgetLeaseError);
    expect(existsSync(join(runDir, "state.json"))).toBe(false);
    expect(readFileSync(join(runDir, "budget.json"), "utf8")).toBe(record);
    holder.close();
  });

  it("refuses a run directory whose spend record has no ledger binding, without touching its state", async () => {
    const runsRoot = scratch("runs");
    const runDir = join(runsRoot, "lease-run");
    const holder = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, runRecordPath: join(runDir, "budget.json") }, "lease-run");
    holder.close();
    await expect(run(runsRoot, { input: 1, output: 1 })).rejects.toThrow(SpendingPolicyError);
    await expect(run(runsRoot, { input: 1, output: 1 })).rejects.toThrow("missing original ledger binding");
    expect(existsSync(join(runDir, "ledger-binding.json"))).toBe(false);
    expect(existsSync(join(runDir, "state.json"))).toBe(false);
  });
});

describe("an overrun on a context-compaction summary", () => {
  it("records the billed cost, aborts the session and returns the summary response instead of throwing into the runtime", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10 }, "r");
    let aborted = 0;
    const agentLike: any = {
      onPayload: undefined,
      async streamFunction(_model: unknown, _context: unknown, options: any = {}) {
        await options.onPayload?.({ messages: [{ role: "user", content: "summarize" }] }, _model);
        return { result: async () => ({ role: "assistant", stopReason: "stop", usage: { input: 900_000, output: 0 }, content: [] }) };
      },
    };
    const session: any = { agent: agentLike, settingsManager: { setCacheWarmingMode: () => {} }, setAutoCompactionEnabled: () => {}, subscribe: () => () => {}, async prompt() {}, abort: () => { aborted++; }, dispose() {} };
    const agent = wrapSession(session, { role: "coder", cwd: "/tmp", systemPrompt: "", turnTimeoutMs: 1000, maxToolCallsPerTurn: 3, budget });
    const stream = await agentLike.streamFunction({}, {}, {});
    await expect(stream.result()).resolves.toMatchObject({ stopReason: "stop" });
    expect(aborted).toBe(1);
    expect(agent.usage().costUsd).toBeCloseTo(0.9, 9);
    expect(budget.snapshot().overruns).toBe(1);
    expect(() => budget.reserve(1, 0)).toThrow(BUDGET_OVERRUN);
  });
});
