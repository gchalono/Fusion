/**
 * FNXC:AutonomousRunBudget 2026-12-20-22:05:
 * Spending guard contracts: worst-case reservation before transport, refusal at the limit, settlement to actual usage, errored requests stay charged, output cap enforced in the payload, cumulative ledger shared across runs.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetGuard, BUDGET_REFUSAL } from "../budget.js";

const pricing = { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 };

describe("BudgetGuard", () => {
  it("reserves worst case, refuses past the limit, and settles to actual cost", () => {
    const guard = new BudgetGuard({ maxCostUsd: 0.001, pricing, maxOutputTokensPerCall: 1000 }, "r1");
    const first = guard.reserve(1000, 1000); // 0.0001 + 0.0005
    expect(first.usd).toBeCloseTo(0.0006, 10);
    expect(() => guard.reserve(1000, 1000)).toThrow(BUDGET_REFUSAL); // pending counts
    expect(guard.settle({ input: 500, cacheRead: 500, output: 100 })).toBeCloseTo((500 * 0.1 + 500 * 0.01 + 100 * 0.5) / 1e6, 12);
    expect(() => guard.reserve(1000, 1000)).not.toThrow();
    expect(guard.snapshot()).toMatchObject({ reservations: 2, settled: 1, refused: 1 });
  });

  it("keeps the full reservation for a request that ends without usage", () => {
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000 }, "r1");
    const reservation = guard.reserve(2000, 1000);
    expect(guard.settle(undefined)).toBe(reservation.usd);
    expect(guard.snapshot().committedUsd).toBe(reservation.usd);
  });

  it("caps the output field written into the payload and reserves against it", () => {
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 2000 }, "r1");
    expect(guard.guardPayload({ input: [], max_output_tokens: 128000 }).max_output_tokens).toBe(2000);
    expect(guard.guardPayload({ messages: [] }).max_completion_tokens).toBe(2000);
    expect(guard.guardPayload({ input: [] }).max_output_tokens).toBe(2000);
    expect(guard.guardPayload({ messages: [], max_tokens: 500 }).max_tokens).toBe(500);
  });

  it("applies the long-context tier", () => {
    const guard = new BudgetGuard({ maxCostUsd: 10, pricing: { ...pricing, longContextThreshold: 272000, longInputPer1M: 0.2, longOutputPer1M: 0.75 }, maxOutputTokensPerCall: 1000 }, "r1");
    expect(guard.costOf({ input: 300000, output: 1000 })).toBeCloseTo((300000 * 0.2 + 1000 * 0.75) / 1e6, 12);
  });

  it("shares one ceiling across runs through the ledger", () => {
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "fusion-budget-")), "ledger.json");
    const a = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-a");
    a.reserve(1000, 1000);
    a.settle({ input: 1_000_000, output: 2_000_000 }); // $1.10
    const b = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-b");
    expect(b.priorLedgerUsd).toBeCloseTo(1.1, 10);
    expect(b.limitUsd).toBeCloseTo(0.9, 10);
    // Resuming run-a keeps its own committed spend against it.
    const aResumed = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-a");
    expect(aResumed.snapshot().committedUsd).toBeCloseTo(1.1, 10);
    expect(aResumed.remainingUsd()).toBeCloseTo(0.9, 10);
    expect(JSON.parse(readFileSync(ledgerPath, "utf8")).runs["run-a"].committedUsd).toBeCloseTo(1.1, 10);
  });
});
