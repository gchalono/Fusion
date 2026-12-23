/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:07:
 * Audit finding "concurrent budget over-authorization", reproduced across real processes: runs sharing one ledger and ceiling, started at the same instant, must together never be granted more than the ceiling, and no settlement may be lost.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BudgetGuard } from "../budget.js";

const here = dirname(fileURLToPath(import.meta.url));
const tsx = join(here, "../../../../../node_modules/.bin/tsx");

function workerResult(ledger: string, runId: string, startAt: number, runRecordPath?: string): Promise<{ granted: number; refused?: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(tsx, [join(here, "fixtures/budget-worker.ts"), ledger, runId, String(startAt), ...(runRecordPath ? [runRecordPath] : [])], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out) as { granted: number; refused?: string }) : reject(new Error(`worker exited ${code}`))));
  });
}
const worker = async (ledger: string, runId: string, startAt: number) => (await workerResult(ledger, runId, startAt)).granted;

describe("shared ledger across processes", () => {
  it("never grants more than the ceiling in total and loses no settlement", async () => {
    const ledger = join(mkdtempSync(join(tmpdir(), "fusion-budget-conc-")), "ledger.json");
    const startAt = Date.now() + 2500;
    const granted = await Promise.all(["a", "b", "c", "d"].map((id) => worker(ledger, id, startAt)));
    const total = granted.reduce((a, b) => a + b, 0);
    const recorded = Object.values((JSON.parse(readFileSync(ledger, "utf8")) as { runs: Record<string, { committedUsd: number; pendingUsd: number }> }).runs);
    expect(total).toBeLessThanOrEqual(1 + 1e-9);
    // The ceiling is fully usable: every $0.01 step fits exactly.
    expect(total).toBeCloseTo(1, 9);
    // Every grant is in the ledger (no lost update), and nothing is left pending.
    expect(recorded.reduce((a, r) => a + r.committedUsd, 0)).toBeCloseTo(total, 9);
    expect(recorded.every((r) => r.pendingUsd === 0)).toBe(true);
    expect(granted.filter((g) => g > 0).length).toBeGreaterThan(1);
  }, 30_000);

  /*
  FNXC:AutonomousRunBudget 2026-12-21-19:16:
  Codex acceptance F1 across real processes: workers that share one run id (and run record) start at the same instant. Only one may spend; the others are refused at construction while it is alive, or resume after it exited and find the ceiling spent.
  */
  it("lets only one of several processes with the same run id spend, and records every grant", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-budget-same-"));
    const ledger = join(dir, "ledger.json");
    const startAt = Date.now() + 2500;
    const results = await Promise.all([1, 2, 3, 4].map(() => workerResult(ledger, "same", startAt, join(dir, "budget.json"))));
    const total = results.reduce((a, r) => a + r.granted, 0);
    expect(results.filter((r) => r.granted > 0)).toHaveLength(1);
    expect(results.every((r) => r.refused === undefined || r.refused === "BudgetLeaseError")).toBe(true);
    expect(total).toBeCloseTo(1, 9);
    const entry = (JSON.parse(readFileSync(ledger, "utf8")) as { runs: Record<string, { committedUsd: number; pendingUsd: number }> }).runs.same!;
    expect(entry.committedUsd).toBeCloseTo(total, 9);
    expect(entry.pendingUsd).toBe(0);
  }, 30_000);

  it("refuses a second process while the first holds the run id with a reservation in flight, then lets it resume once the first is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-budget-live-"));
    const ledger = join(dir, "ledger.json");
    const record = join(dir, "budget.json");
    const holder = new BudgetGuard({ maxCostUsd: 1, pricing: { inputPer1M: 10_000, cacheWritePer1M: 10_000, outputPer1M: 0 }, maxOutputTokensPerCall: 1, ledgerPath: ledger, ledgerCeilingUsd: 1, runRecordPath: record }, "same");
    holder.reserve(60, 1); // $0.60 in flight
    expect(await workerResult(ledger, "same", 0, record)).toEqual({ granted: 0, refused: "BudgetLeaseError" });
    holder.settle({ input: 50 }); // $0.50 actual
    holder.close();
    // The resumed process inherits $0.50 and may spend only the remaining $0.50.
    expect((await workerResult(ledger, "same", 0, record)).granted).toBeCloseTo(0.5, 9);
    expect((JSON.parse(readFileSync(ledger, "utf8")) as { runs: Record<string, { committedUsd: number }> }).runs.same!.committedUsd).toBeCloseTo(1, 9);
  }, 30_000);
});
