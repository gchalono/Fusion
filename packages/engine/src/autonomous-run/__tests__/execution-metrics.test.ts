import { describe, expect, it } from "vitest";
import { executionMetrics, observeTurn, usageDelta } from "../execution-metrics.js";

const blank = () => ({
  modelCalls: 0, toolCalls: 0, inputTokens: 0, cachedInputTokens: 0,
  cacheWriteTokens: 0, outputTokens: 0, costUsd: 0,
});

describe("execution metrics (numeric-only, offline)", () => {
  it("attributes cache tokens and prices without changing the spending guard", () => {
    const before = blank();
    const after = { ...blank(), modelCalls: 2, toolCalls: 3, inputTokens: 400, cachedInputTokens: 100, outputTokens: 60, costUsd: 0.012 };
    expect(usageDelta(before, after)).toEqual(after);
    expect(() => usageDelta(after, before)).toThrow(/decreasing/);
  });

  it("preserves role aggregates and differentiates reservations from attributed cost", () => {
    const usage = { ...blank(), modelCalls: 2, toolCalls: 3, inputTokens: 400, cachedInputTokens: 100, outputTokens: 60, costUsd: 0.012 };
    const result = executionMetrics({
      outcome: "success", durationMs: 12000,
      usage: { planner: usage, coder: blank(), reviewer: blank() },
      turns: [{ ...usage, role: "planner", stage: "planning", wallMs: 700, error: false }],
      verifications: [{ passed: false, durationMs: 500, iteration: 0 }, { passed: true, durationMs: 400, iteration: 1 }],
      reviews: [{ verdict: "revise" }, { verdict: "approve" }],
      budget: { committedUsd: 0.02, pendingUsd: 0.03, reservations: 3, settled: 2, refused: 1 },
    });
    expect(result.perStageAndRole).toHaveLength(1);
    expect(result.perStageAndRole[0]).toMatchObject({ role: "planner", stage: "planning", modelCalls: 2, wallMs: 700 });
    expect(result.totals.modelCalls).toBe(2);
    expect(result.cost?.accountedVersusCommittedUsd).toBeCloseTo(-0.008);
    expect(result.time.pureModelLatencyMs).toBeNull();
    expect(result.verification.repairsAttempted).toBe(1);
    expect(result.review.revisions).toBe(1);
    expect(result.costPerCompletedAssignmentUsd).toBeCloseTo(0.012);
    expect(result.costPerReviewApprovedAssignmentUsd).toBeCloseTo(0.012);
  });

  it("measures actual tool wall time when available and never fabricates it for old runs", () => {
    const used = { ...blank(), toolCalls: 2, toolExecutionMs: 700 };
    const legacy = blank();
    const original = { outcome: "success", usage: { planner: used, coder: blank(), reviewer: blank() },
      turns: [{ ...used, role: "planner" as const, stage: "planning", wallMs: 1500, error: false }],
      verifications: [{ passed: true, durationMs: 300 }], reviews: [{ verdict: "approve" }] };
    const measured = executionMetrics(original);
    expect(measured.time.toolExecutionMs).toBe(700);
    expect(measured.time.modelTurnWallMs).toBe(1500);
    expect(measured.time.pureModelLatencyMs).toBeNull();
    expect(measured.perStageAndRole[0].toolExecutionMs).toBe(700);
    const missing = executionMetrics({ ...original, usage: { planner: legacy, coder: blank(), reviewer: blank() }, turns: [] });
    expect(missing.time.toolExecutionMs).toBeNull();
  });

  it("abstention, old states, and failed outcomes cannot claim accepted cost or time", () => {
    const result = executionMetrics({ outcome: "unapproved", usage: { planner: blank(), coder: blank(), reviewer: blank() }, verifications: [], reviews: [] });
    expect(result.perStageAndRole).toEqual([]);
    expect(result.cost).toBeNull();
    expect(result.costPerCompletedAssignmentUsd).toBeNull();
    expect(result.timePerCompletedAssignmentMs).toBeNull();
    expect(result.costPerReviewApprovedAssignmentUsd).toBeNull();
  });

  it("distinguishes reported charges from accounted charges, and retains unknown cost as null", () => {
    const reported = { ...blank(), modelCalls: 1, costUsd: 0.015, runtimeReportedCostUsd: 0.011 };
    const unknown = { ...blank(), modelCalls: 1, costUsd: 0.015 };
    const base = {
      outcome: "success", durationMs: 1000, verifications: [{ passed: true, durationMs: 200 }], reviews: [{ verdict: "approve" }],
      budget: { committedUsd: 0.017, pendingUsd: 0.002, reservations: 2, settled: 1, refused: 0 },
    };
    const value = executionMetrics({ ...base, usage: { planner: reported, coder: blank(), reviewer: blank() } });
    expect(value.totals.runtimeReportedCostUsd).toBeCloseTo(0.011);
    expect(value.cost?.runtimeReportedVersusCommittedUsd).toBeCloseTo(-0.006);
    const missing = executionMetrics({ ...base, usage: { planner: unknown, coder: blank(), reviewer: blank() } });
    expect(missing.totals.runtimeReportedCostUsd).toBeNull();
    expect(missing.cost?.runtimeReportedVersusCommittedUsd).toBeNull();
  });

  it("redacts malformed legacy stage and outcome strings", () => {
    const metric = executionMetrics({
      outcome: "PROTECTED OUTCOME SECRET",
      usage: { planner: blank(), coder: blank(), reviewer: blank() },
      turns: [{ ...blank(), role: "planner", stage: "PROTECTED STAGE SECRET", wallMs: 20, error: false }],
      verifications: [], reviews: [],
    });
    expect(metric.outcome).toBe("in_progress");
    expect(metric.perStageAndRole[0].stage).toBe("unknown");
    expect(JSON.stringify(metric)).not.toContain("PROTECTED");
  });

  it("counts only actual repair iterations across completed and resumed review rounds", () => {
    const data = { outcome: "success", usage: { planner: blank(), coder: blank(), reviewer: blank() },
      reviews: [{ verdict: "revise" }, { verdict: "approve" }],
      verifications: [
        { passed: false, durationMs: 20, iteration: 0 },
        { passed: true, durationMs: 20, iteration: 1 },
        { passed: true, durationMs: 20, iteration: 0 },
      ],
    };
    expect(executionMetrics(data).verification.repairsAttempted).toBe(1);
    expect(executionMetrics({ ...data, verifications: [{ passed: false, durationMs: 20 }] }).verification.repairsAttempted).toBeNull();
  });

  it("preserves cached and failed-call counters on resumed usage without inventing provider cost", () => {
    const p = { ...blank(), modelCalls: 3, inputTokens: 410, cachedInputTokens: 150,
      cacheWriteTokens: 20, outputTokens: 70, costUsd: 0.04 };
    const first = { ...blank(), modelCalls: 1, inputTokens: 120, cachedInputTokens: 50,
      outputTokens: 10, costUsd: 0.01 };
    const second = { ...blank(), modelCalls: 2, inputTokens: 290, cachedInputTokens: 100,
      cacheWriteTokens: 20, outputTokens: 60, costUsd: 0.03 };
    expect(usageDelta(first, p)).toMatchObject({ modelCalls: 2, inputTokens: 290, cachedInputTokens: 100, outputTokens: 60 });
    const state = {
      outcome: "failed", durationMs: 3000,
      usage: { planner: p, coder: blank(), reviewer: blank() },
      turns: [
        { ...first, role: "planner" as const, stage: "planning", wallMs: 500, error: false },
        { ...second, role: "planner" as const, stage: "planning", wallMs: 900, error: true },
      ],
      verifications: [], reviews: [],
      budget: { committedUsd: 0.06, pendingUsd: 0.02, reservations: 4, settled: 3, refused: 1, abandoned: 1, abandonedUsd: 0.02 },
    };
    const metrics = executionMetrics(state);
    expect(metrics.totals.modelCalls).toBe(3);
    expect(metrics.totals.cachedInputTokens).toBe(150);
    expect(metrics.totals.cacheWriteTokens).toBe(20);
    expect(metrics.perStageAndRole[0].error).toBe(true);
    expect(metrics.totals.runtimeReportedCostUsd).toBeNull();
    expect(metrics.cost?.accountedVersusCommittedUsd).toBeCloseTo(-0.02);
    expect(metrics.cost?.abandoned).toBe(1);
    expect(metrics.costPerCompletedAssignmentUsd).toBeNull();
  });

  it("accounts a completed and a rejected prompt without suppressing the original exception", async () => {
    const events: Array<{ rejected: boolean; modelCalls: number; error: boolean }> = [];
    let current = blank();
    const after = async (result: { error?: string } | undefined, rejected: boolean) => {
      events.push({ rejected, modelCalls: current.modelCalls, error: rejected || Boolean(result?.error) });
    };
    const success = await observeTurn(async () => {
      current = { ...current, modelCalls: 1, inputTokens: 100, cachedInputTokens: 40 };
      return { error: undefined };
    }, after);
    expect(success.error).toBeUndefined();
    await expect(observeTurn(async (): Promise<{ error?: string }> => {
      current = { ...current, modelCalls: 2, inputTokens: 180, cachedInputTokens: 80, costUsd: 0.02 };
      throw new Error("transport failed after settlement");
    }, after)).rejects.toThrow(/transport failed/);
    expect(events).toEqual([
      { rejected: false, modelCalls: 1, error: false },
      { rejected: true, modelCalls: 2, error: true },
    ]);
  });

  it("does not serialize task text, evidence, provider prompts or tool output", () => {
    const state = { outcome: "failed", usage: { planner: blank(), coder: blank(), reviewer: blank() },
      verifications: [], reviews: [], task: "PROTECTED TASK TEXT", hiddenFixture: { key: "SECRET" } };
    // Treat even a hostile/legacy state with unexpected nested fields as untrusted.
    (state.usage.planner as typeof state.usage.planner & { leakedPrompt: string }).leakedPrompt = "PROTECTED ROLE PROMPT";
    (state as typeof state & { budget: Record<string, unknown> }).budget = {
      committedUsd: 0, pendingUsd: 0, reservations: 0, settled: 0, refused: 0,
      apiKey: "SECRET TOKEN",
    };
    const result = JSON.stringify(executionMetrics(state));
    expect(result).not.toContain("PROTECTED");
    expect(result).not.toContain("SECRET");
    expect(result).not.toContain("task");
  });
});
