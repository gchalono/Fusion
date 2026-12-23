/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:14:
 * Fast coverage for run recovery: which stored runs may resume (recoverable vs terminal), how the spending guard carries an interrupted attempt's spend (open reservations closed once at their worst case, ids continuing, the per-run cap spanning resumes), the coder replay prompt, and the report lines.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage } from "../agents.js";
import { BudgetGuard } from "../budget.js";
import { resumeDisposition, type RunState } from "../pipeline.js";
import { recoveryPrompt } from "../prompts.js";
import { simulateCrash } from "./fixtures/budget-lease.js";
import { renderReport } from "../report.js";

const pricing = { inputPer1M: 0.1, outputPer1M: 0.5 };
const recordPath = () => join(mkdtempSync(join(tmpdir(), "fusion-recovery-")), "budget.json");

describe("resumeDisposition", () => {
  it.each([
    [{ phase: "coding" }, true],
    [{ phase: "done" }, false],
    [{ phase: "done", outcome: "success" }, false],
    [{ phase: "reviewing", outcome: "unapproved" }, false],
    [{ phase: "committing", outcome: "unapproved", completedPhases: ["preparing", "planning", "coding", "reviewing", "committing"] }, false],
    // Reviewed but stopped before the local commit: resuming only commits, never reviews or pushes.
    [{ phase: "committing", outcome: "unapproved", completedPhases: ["preparing", "planning", "coding", "reviewing"] }, true],
    [{ phase: "coding", outcome: "blocked", failureReason: "needs credentials" }, false],
    [{ phase: "reviewing", outcome: "tradeoff_required" }, true],
    [{ phase: "coding", outcome: "timed_out" }, true],
    [{ phase: "coding", outcome: "budget_exhausted" }, true],
    [{ phase: "coding", outcome: "failed", failureRecoverable: true, failureReason: "coder model error: 503" }, true],
    [{ phase: "verifying", outcome: "failed", failureRecoverable: false, failureReason: "verification still failing after 3 repair attempts" }, false],
    // State files written before recovery existed carry no classification: treated as terminal.
    [{ phase: "verifying", outcome: "failed", failureReason: "old failure" }, false],
  ] as const)("%j -> resumable %s", (state, resumable) => {
    expect(resumeDisposition(state as Parameters<typeof resumeDisposition>[0]).resumable).toBe(resumable);
  });

  it("explains why an unapproved run is refused and how to continue a spending stop", () => {
    expect(resumeDisposition({ phase: "reviewing", outcome: "unapproved" }).reason).toContain("extra rounds");
    expect(resumeDisposition({ phase: "coding", outcome: "budget_exhausted" }).reason).toContain("raise --max-cost-usd");
  });
});

describe("spending guard across an interruption", () => {
  it("closes reservations left open by the interrupted process once, at their worst case, and continues reservation ids", () => {
    const runRecordPath = recordPath();
    const options = { maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000, runRecordPath };
    const first = new BudgetGuard(options, "r1");
    const settledCost = first.settle({ input: 1000, output: 100 }, first.reserve(1000, 1000).id);
    const open = first.reserve(2000, 1000);
    // The process dies here with `open` in flight.
    simulateCrash(runRecordPath);
    const resumed = new BudgetGuard(options, "r1");
    expect(resumed.snapshot()).toMatchObject({ reservations: 2, settled: 2, pendingUsd: 0, abandoned: 1 });
    expect(resumed.snapshot().abandonedUsd).toBeCloseTo(open.usd, 12);
    expect(resumed.snapshot().committedUsd).toBeCloseTo(settledCost + open.usd, 12);
    // Nothing from the dead process can be settled again.
    expect(resumed.settle({ input: 1, output: 1 })).toBe(0);
    expect(resumed.reserve(10, 10).id).toBe(3);
  });

  it("counts an attempt's abandoned reservations once even when the resumed attempt is interrupted before any request", () => {
    const runRecordPath = recordPath();
    const options = { maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000, runRecordPath };
    const open = new BudgetGuard(options, "r1").reserve(2000, 1000);
    simulateCrash(runRecordPath);
    new BudgetGuard(options, "r1");
    simulateCrash(runRecordPath);
    const third = new BudgetGuard(options, "r1");
    expect(third.snapshot()).toMatchObject({ reservations: 1, settled: 1, abandoned: 1 });
    expect(third.snapshot().committedUsd).toBeCloseTo(open.usd, 12);
    expect(JSON.parse(readFileSync(runRecordPath, "utf8"))).toMatchObject({ reservations: 1, settled: 1, pendingUsd: 0, abandoned: 1 });
  });

  it("applies the per-run cap to the whole run across resumes", () => {
    const runRecordPath = recordPath();
    const options = { maxCostUsd: 0.01, pricing, maxOutputTokensPerCall: 1000, runRecordPath };
    const first = new BudgetGuard(options, "r1");
    first.settle({ input: 60_000, output: 4000 }, first.reserve(60_000, 4000).id); // $0.008 actual against a $0.0095 reservation
    simulateCrash(runRecordPath);
    const resumed = new BudgetGuard(options, "r1");
    expect(resumed.remainingUsd()).toBeCloseTo(0.002, 12);
    expect(() => resumed.reserve(30_000, 1000)).toThrow(/exceeds remaining budget/);
    // Raising the cap is the operator's explicit way to continue.
    resumed.close();
    expect(new BudgetGuard({ ...options, maxCostUsd: 0.05 }, "r1").remainingUsd()).toBeCloseTo(0.042, 12);
  });

  it("keeps the shared ledger and the run record in agreement", () => {
    const runRecordPath = recordPath();
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "fusion-recovery-ledger-")), "ledger.json");
    const options = { maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000, runRecordPath, ledgerPath, ledgerCeilingUsd: 2 };
    const open = new BudgetGuard(options, "r1").reserve(2000, 1000);
    simulateCrash(ledgerPath, "r1");
    simulateCrash(runRecordPath);
    const resumed = new BudgetGuard(options, "r1");
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8")).runs.r1;
    expect(ledger.pendingUsd).toBe(0);
    expect(ledger.committedUsd).toBeCloseTo(open.usd, 12);
    expect(resumed.snapshot().committedUsd).toBeCloseTo(open.usd, 12);
  });
});

describe("recovery prompt and report", () => {
  it("replays the interrupted instruction with the assignment and every acceptance criterion verbatim", () => {
    const prompt = recoveryPrompt("Add a budget command", ["budget stores cents", "README documents budgets"], "Fix the failing test in budget_test.py");
    expect(prompt).toContain("<assignment>\nAdd a budget command\n</assignment>");
    expect(prompt).toContain("1. budget stores cents\n2. README documents budgets");
    expect(prompt).toContain("<instruction>\nFix the failing test in budget_test.py\n</instruction>");
    expect(prompt).toContain("files on disk keep everything the interrupted turn wrote");
  });

  it("reports each resume and the reservations interrupted attempts left open", () => {
    const state = {
      version: 1, runId: "r", runDir: "/tmp/r", task: "t", repo: "o/r", createdAt: "", updatedAt: "", phase: "done", completedPhases: [], verifications: [], reviews: [], filesChanged: [],
      usage: { planner: emptyUsage(), coder: emptyUsage(), reviewer: emptyUsage() }, models: {},
      resumes: [{ at: "2026-12-21T04:00:00.000Z", phase: "coding", previous: "interrupted", step: "code" }, { at: "2026-12-21T04:05:00.000Z", phase: "reviewing", previous: "timed_out", reason: "maximum run duration (1 min) exceeded" }],
      budget: { limitUsd: 1, committedUsd: 0.01, pendingUsd: 0, reservations: 5, settled: 5, refused: 0, priorLedgerUsd: 0, abandoned: 1, abandonedUsd: 0.0024, maxOutputTokensPerCall: 4000, pricing },
    } as unknown as RunState;
    const report = renderReport(state);
    expect(report).toContain("Resumed 2 times");
    expect(report).toContain("- 2026-12-21T04:00:00.000Z: after interrupted in coding, continued at the code step");
    expect(report).toContain("- 2026-12-21T04:05:00.000Z: after timed_out in reviewing — maximum run duration (1 min) exceeded");
    expect(report).toContain("1 left open by interrupted attempts, charged at their worst case ($0.002400)");
    expect(renderReport({ ...state, resumes: undefined })).not.toContain("Resumed");
  });
});
