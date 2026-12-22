/**
 * Safe, compact run progress from persisted controller accounting.
 * No cost approximation is invented when the guard is absent.
 */
import type { RunState } from "./pipeline.js";
import type { AgentRole } from "./agents.js";

export function usageProgress(state: Pick<RunState, "usage" | "budget" | "verifications" | "reviews">, role: AgentRole): string {
  const usage = Object.values(state.usage);
  const totalInput = usage.reduce((value, item) => value + (item?.inputTokens ?? 0), 0);
  const totalOutput = usage.reduce((value, item) => value + (item?.outputTokens ?? 0), 0);
  const calls = usage.reduce((value, item) => value + (item?.modelCalls ?? 0), 0);
  const price = state.budget
    ? `guard settled $${state.budget.committedUsd.toFixed(4)}, pending $${state.budget.pendingUsd.toFixed(4)}, remaining run cap $${Math.max(0, state.budget.limitUsd - state.budget.committedUsd - state.budget.pendingUsd).toFixed(4)} (shared ledger may bind)`
    : `reported cost $${usage.reduce((value, item) => value + (item?.costUsd ?? 0), 0).toFixed(4)} (no authorized guard budget)`;
  const passed = state.verifications.filter((check) => check.passed).length;
  const failed = state.verifications.length - passed;
  return `${role} turn complete | tokens: ${totalInput} in / ${totalOutput} out | calls: ${calls} | ${price} | checks: ${passed} pass / ${failed} fail | reviews: ${state.reviews.length}`;
}
