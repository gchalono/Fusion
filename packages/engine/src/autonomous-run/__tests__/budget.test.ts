/**
 * FNXC:AutonomousRunBudget 2026-12-20-22:05:
 * Spending guard contracts: worst-case reservation before transport, refusal at the limit, settlement to actual usage, errored requests stay charged, output cap enforced in the payload, cumulative ledger shared across runs.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetGuard, BUDGET_REFUSAL, recoverAbandonedBudgetBreakLock } from "../budget.js";

const pricing = { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01, cacheWritePer1M: 0.125 };

describe("BudgetGuard", () => {
  it("reserves worst case, refuses past the limit, and settles to actual cost", () => {
    const guard = new BudgetGuard({ maxCostUsd: 0.001, pricing, maxOutputTokensPerCall: 1000 }, "r1");
    const first = guard.reserve(1000, 1000); // input reserved at the cache-write rate: 0.000125 + 0.0005
    expect(first.usd).toBeCloseTo(0.000625, 10);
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

  it("reserves input at no less than the request's full UTF-8 byte count on every path", () => {
    // FNXC:AutonomousRunBudget 2026-12-22-19:40: input tokens are bounded by request bytes; the former bytes/3 average is not a proven bound.
    for (const authorizedModel of [undefined, "openai/gpt-4.1"]) {
      for (const content of ["x".repeat(30_000), "\u00e9\u4e2d".repeat(6_000)]) {
        const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1, ...(authorizedModel ? { authorizedModel } : {}) }, "r-bytes");
        const payload = { ...(authorizedModel ? { model: "gpt-4.1" } : {}), input: [{ role: "user", content }] };
        const { payload: sent } = guard.guardRequest(payload, authorizedModel);
        const bytes = Buffer.byteLength(JSON.stringify(sent), "utf8");
        const reference = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1 }, "r-ref").reserve(bytes, 1).usd;
        expect(guard.snapshot().pendingUsd).toBeGreaterThanOrEqual(reference);
        expect(BudgetGuard.estimateInputTokens(sent)).toBe(bytes);
      }
    }
  });

  it("rejects reservations and settlements without the exact priced model identity", () => {
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 2000, authorizedModel: "openai/gpt-4.1" }, "r-model");
    expect(() => guard.guardRequest({ messages: [] }, "anthropic/claude-sonnet")).toThrow(/authorized model/);
    expect(guard.snapshot().reservations).toBe(0);
    const request = guard.guardRequest({ model: "gpt-4.1", messages: [] }, "openai/gpt-4.1");
    expect(() => guard.settle({ input: 1, output: 1, modelIdentity: "anthropic/claude-sonnet" }, request.reservationId)).toThrow(/authorized model/);
    expect(guard.settle({ input: 1, output: 1, modelIdentity: "openai/gpt-4.1" }, request.reservationId)).toBeGreaterThan(0);
  });

  it("rejects provider and model overrides in the outgoing request before reserving spend", () => {
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 2000, authorizedModel: "openai/gpt-4.1" }, "r-payload-model");
    expect(() => guard.guardRequest({ model: "o1", messages: [] }, "openai/gpt-4.1")).toThrow(/outgoing request model/);
    expect(() => guard.guardRequest({ provider: "anthropic", model: "gpt-4.1", messages: [] }, "openai/gpt-4.1")).toThrow(/outgoing request provider/);
    expect(guard.snapshot().reservations).toBe(0);
    const request = guard.guardRequest({ model: "gpt-4.1", messages: [] }, "openai/gpt-4.1");
    expect(request.reservationId).toBe(1);
  });

  it("refuses a request if the configured prices changed after authorization", () => {
    const mutablePricing = { ...pricing };
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing: mutablePricing, maxOutputTokensPerCall: 2000, authorizedModel: "openai/gpt-4.1" }, "r-pricing-identity");
    mutablePricing.outputPer1M += 1;
    expect(() => guard.guardRequest({ model: "gpt-4.1", messages: [] }, "openai/gpt-4.1")).toThrow(/pricing identity changed/);
    expect(guard.snapshot().reservations).toBe(0);
  });

  it("charges cache writes at the cache-write rate and never less than the provider-reported cost", () => {
    // FNXC:AutonomousRunBudget 2026-12-20-23:22: regression for the first live GPT-6 Luna call (3 input, 18015 cache-write, 5 output tokens; provider total $0.002254675).
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 256 }, "r1");
    const live = { input: 3, cacheWrite: 18015, output: 5 };
    expect(guard.costOf(live)).toBeCloseTo((3 * 0.1 + 18015 * 0.125 + 5 * 0.5) / 1e6, 12);
    expect(guard.costOf({ ...live, costUsd: 0.01 })).toBe(0.01);
    // Unconfigured cache-write price falls back above the input rate, never at it.
    const fallback = new BudgetGuard({ maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 256 }, "r2");
    expect(fallback.costOf({ cacheWrite: 1_000_000 })).toBeCloseTo(0.125, 12);
    // A request reporting only cache-write usage is settled from usage, not left at its reservation.
    fallback.reserve(1000, 256);
    expect(fallback.settle({ cacheWrite: 1000 })).toBeCloseTo(0.000125, 12);
  });

  it("applies the long-context tier", () => {
    const guard = new BudgetGuard({ maxCostUsd: 10, pricing: { ...pricing, longContextThreshold: 272000, longInputPer1M: 0.2, longOutputPer1M: 0.75 }, maxOutputTokensPerCall: 1000 }, "r1");
    expect(guard.costOf({ input: 300000, output: 1000 })).toBeCloseTo((300000 * 0.2 + 1000 * 0.75) / 1e6, 12);
  });

  it("shares one ceiling across runs through the ledger", () => {
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "fusion-budget-")), "ledger.json");
    const a = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-a");
    a.reserve(1_000_000, 2_000_000); // $1.125 worst case
    a.settle({ input: 1_000_000, output: 2_000_000 }); // $1.10
    const b = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-b");
    expect(b.priorLedgerUsd).toBeCloseTo(1.1, 10);
    expect(b.limitUsd).toBeCloseTo(0.9, 10);
    // Resuming run-a (after it released its lease) keeps its own committed spend against it.
    a.close();
    const aResumed = new BudgetGuard({ maxCostUsd: 2, pricing, maxOutputTokensPerCall: 1000, ledgerPath, ledgerCeilingUsd: 2 }, "run-a");
    expect(aResumed.snapshot().committedUsd).toBeCloseTo(1.1, 10);
    expect(aResumed.remainingUsd()).toBeCloseTo(0.9, 10);
    expect(JSON.parse(readFileSync(ledgerPath, "utf8")).runs["run-a"].committedUsd).toBeCloseTo(1.1, 10);
  });
});

describe("operator recovery for abandoned budget break locks", () => {
  it("removes a recorded dead local owner only after explicit operator confirmation", () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-budget-break-recovery-"));
    const ledger = join(dir, "ledger.json");
    const breaker = `${ledger}.lock.break`;
    writeFileSync(breaker, JSON.stringify({ pid: 2_147_483_647, host: hostname(), start: "old", token: "manual-test" }));
    expect(() => recoverAbandonedBudgetBreakLock(ledger, "all-budget-writers-stopped")).not.toThrow();
    expect(existsSync(breaker)).toBe(false);
  });

  it("refuses a live owner, an unrecorded legacy lock, and missing confirmation", () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-budget-break-refusal-"));
    const ledger = join(dir, "ledger.json");
    const breaker = `${ledger}.lock.break`;
    writeFileSync(breaker, JSON.stringify({ pid: process.pid, host: hostname(), token: "live-test" }));
    expect(() => recoverAbandonedBudgetBreakLock(ledger, "all-budget-writers-stopped")).toThrow(/live process/);
    writeFileSync(breaker, "");
    expect(() => recoverAbandonedBudgetBreakLock(ledger, "all-budget-writers-stopped")).toThrow(/no verifiable owner/);
    expect(() => recoverAbandonedBudgetBreakLock(ledger, "operator-confirmed" as never)).toThrow(/requires confirmation/);
    expect(existsSync(breaker)).toBe(true);
  });

});

describe("BudgetGuard per-model pricing", () => {
  // FNXC:AutonomousRunBudget 2026-12-25-21:05: per-identity pricing for a stronger reviewer; every identity outside the authorized set is still refused, and each request is reserved and settled at its own identity's prices.
  it("prices each authorized identity by its own schedule and refuses any other", () => {
    const strong = { inputPer1M: 2, outputPer1M: 8 };
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000, authorizedModel: "openai/small", additionalPricing: { "openai/strong": strong } }, "r-multi");
    const small = guard.guardRequest({ model: "small", messages: [] }, "openai/small");
    const big = guard.guardRequest({ model: "strong", messages: [] }, "openai/strong");
    expect(() => guard.guardRequest({ model: "strong", messages: [] }, "openai/small")).toThrow(/outgoing request model/);
    expect(() => guard.guardRequest({ model: "other", messages: [] }, "openai/other")).toThrow(/authorized model/);
    expect(guard.settle({ input: 1000, output: 100 }, big.reservationId, "openai/strong")).toBeCloseTo((1000 * 2 + 100 * 8) / 1e6, 12);
    expect(guard.settle({ input: 1000, output: 100 }, small.reservationId, "openai/small")).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6, 12);
    const again = guard.guardRequest({ model: "strong", messages: [] }, "openai/strong");
    expect(() => guard.settle({ input: 1, output: 1 }, again.reservationId, "openai/small")).toThrow(/reservation .* was made for openai\/strong/);
    expect(() => guard.settle({ input: 1, output: 1 }, again.reservationId, "openai/other")).toThrow(/refused settlement/);
  });

  it("reserves a stronger identity's worst case at its own (higher) rates", () => {
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 1000, authorizedModel: "openai/small", additionalPricing: { "openai/strong": { inputPer1M: 2, outputPer1M: 8 } } }, "r-multi-reserve");
    expect(guard.reserve(1000, 1000, "openai/strong").usd).toBeCloseTo((1000 * 2.5 + 1000 * 8) / 1e6, 12); // input at the 1.25x cache-write default
    expect(guard.reserve(1000, 1000, "openai/small").usd).toBeCloseTo((1000 * 0.125 + 1000 * 0.5) / 1e6, 12);
  });

  it("refuses unreliable or unanchored additional schedules and a mutated one", () => {
    expect(() => new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, authorizedModel: "openai/small", additionalPricing: { "openai/strong": { inputPer1M: 0, outputPer1M: 1 } } }, "r-bad1")).toThrow(/reliable pricing for openai\/strong/);
    expect(() => new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, additionalPricing: { "openai/strong": { inputPer1M: 1, outputPer1M: 1 } } }, "r-bad2")).toThrow(/requires an authorized primary model/);
    const mutable = { inputPer1M: 1, outputPer1M: 1 };
    const guard = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 10, authorizedModel: "openai/small", additionalPricing: { "openai/strong": mutable } }, "r-bad3");
    mutable.outputPer1M = 0.0001;
    expect(() => guard.guardRequest({ model: "strong", messages: [] }, "openai/strong")).toThrow(/pricing identity changed/);
  });
});
