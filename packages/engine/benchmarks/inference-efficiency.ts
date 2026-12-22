/** Offline synthetic overhead benchmark; no model/provider calls or token-savings claim. */
import { performance } from "node:perf_hooks";
import { executionMetrics } from "../src/autonomous-run/execution-metrics.js";
const blank = () => ({ modelCalls: 0, toolCalls: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 });
const usage = { ...blank(), modelCalls: 800, toolCalls: 300, inputTokens: 120000, cachedInputTokens: 30000, outputTokens: 24000, costUsd: 4 };
const turns = Array.from({ length: 800 }, (_, i) => ({
  role: i % 3 === 0 ? "planner" : i % 3 === 1 ? "coder" : "reviewer",
  stage: i % 4 === 0 ? "planning" : i % 4 === 1 ? "implementing" : i % 4 === 2 ? "verifying" : "reviewing",
  ...blank(), modelCalls: 1, inputTokens: 150, cachedInputTokens: 37, outputTokens: 30, costUsd: 0.005, wallMs: 900, error: false,
}));
const state = { outcome: "success", durationMs: 720000, usage: { planner: usage, coder: blank(), reviewer: blank() },
  turns, verifications: [{ passed: false, durationMs: 1000 }, { passed: true, durationMs: 900 }],
  reviews: [{ verdict: "revise" }, { verdict: "approve" }] };
function measure(fn: () => unknown, count: number) {
  const started = performance.now();
  for (let i = 0; i < count; i++) fn();
  return performance.now() - started;
}
for (let i = 0; i < 30; i++) executionMetrics(state);
const loops = 200;
const baseline = measure(() => JSON.stringify(state.usage), loops);
const modified = measure(() => JSON.stringify(executionMetrics(state)), loops);
console.log(JSON.stringify({
  kind: "synthetic_offline_overhead_only", node: process.version, turns: turns.length, loops,
  baselineRoleTotalsSerializeMs: Number(baseline.toFixed(2)),
  newStageMetricAggregateAndSerializeMs: Number(modified.toFixed(2)),
  modelCallsBefore: 800, modelCallsAfter: 800,
  liveInferenceCostBeforeUsd: null, liveInferenceCostAfterUsd: null, promptTokenSavingsMeasured: false,
  notes: "Baseline serializes only role totals; modified also aggregates 800 synthetic turns. This is not a matched speed comparison.",
}, null, 2));
