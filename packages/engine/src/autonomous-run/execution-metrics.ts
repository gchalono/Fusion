/** Numeric-only execution telemetry, derived from the existing role and spending ledgers.
 * Never persist prompts, tool args, source paths, reviewer claims or protected inputs.
 */
export type ExecutionRole = "planner" | "coder" | "reviewer";
export interface UsageCounters {
  modelCalls: number;
  toolCalls: number;
  /** Actual runtime tool execution durations; excludes provider latency. */
  toolExecutionMs?: number;
  /** Extra provider requests sent by in-turn recovery (provider-retry.ts). */
  providerRetries?: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens?: number;
  outputTokens: number;
  /** Guard-accounted cost if budgeted, provider/registry cost otherwise; NOT an invoice. */
  costUsd: number;
  /** Only present when the model runtime explicitly provides a cost figure; not necessarily a bill. */
  runtimeReportedCostUsd?: number;
}
export interface TurnMetric extends UsageCounters {
  role: ExecutionRole;
  /** Controller-owned phase, never model-provided. */
  stage: string;
  /** Includes provider, tool and continuation time; pure model latency is not available. */
  wallMs: number;
  error: boolean;
}
export interface MetricsState {
  outcome?: string;
  durationMs?: number;
  usage: Record<ExecutionRole, UsageCounters>;
  turns?: TurnMetric[];
  verifications: Array<{ passed: boolean; durationMs: number; iteration?: number }>;
  reviews: Array<{ verdict: string }>;
  budget?: { committedUsd: number; pendingUsd: number; reservations: number; settled: number; refused: number; abandoned?: number; abandonedUsd?: number; overruns?: number; overrunUsd?: number };
  compactions?: Partial<Record<ExecutionRole, number>>;
  compactionFailures?: Partial<Record<ExecutionRole, number>>;
}
const keys = ["modelCalls", "toolCalls", "inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "costUsd"] as const;
export function usageDelta(before: UsageCounters, after: UsageCounters): UsageCounters {
  const values = Object.fromEntries(keys.map((key) => [key, (after[key] ?? 0) - (before[key] ?? 0)]));
  if (Object.values(values).some((n) => !Number.isFinite(n) || n < -1e-9)) throw new Error("invalid decreasing or non-finite usage counter");
  if (after.toolExecutionMs !== undefined) {
    values.toolExecutionMs = after.toolExecutionMs - (before.toolExecutionMs ?? 0);
    if (!Number.isFinite(values.toolExecutionMs) || values.toolExecutionMs < -1e-9) throw new Error("invalid tool execution time");
  }
  if (after.runtimeReportedCostUsd !== undefined) {
    values.runtimeReportedCostUsd = after.runtimeReportedCostUsd - (before.runtimeReportedCostUsd ?? 0);
    if (!Number.isFinite(values.runtimeReportedCostUsd) || values.runtimeReportedCostUsd < -1e-9) throw new Error("invalid provider reported cost");
  }
  return values as unknown as UsageCounters;
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const validStages = new Set(["preparing", "planning", "coding", "verifying", "reviewing", "committing", "delivering", "done"]);
const validOutcomes = new Set(["success", "failed", "blocked", "unapproved", "review_escalated", "stalled", "budget_exhausted", "timed_out", "tradeoff_required"]);
// Enums are controller-owned in current code, but a resumed legacy state may be malformed.
const stageName = (value: string) => validStages.has(value) ? value : "unknown";
export function executionMetrics(state: MetricsState) {
  const roles: ExecutionRole[] = ["planner", "coder", "reviewer"];
  const stages = new Map<string, TurnMetric>();
  for (const turn of state.turns ?? []) {
    if (!roles.includes(turn.role)) continue;
    const stage = stageName(turn.stage);
    const key = `${stage}/${turn.role}`;
    const current = stages.get(key) ?? {
      role: turn.role, stage, error: false, wallMs: 0,
      modelCalls: 0, toolCalls: 0, inputTokens: 0, cachedInputTokens: 0,
      cacheWriteTokens: 0, outputTokens: 0, costUsd: 0,
    };
    for (const name of keys) current[name] = (current[name] ?? 0) + (turn[name] ?? 0);
    if (turn.runtimeReportedCostUsd !== undefined)
      current.runtimeReportedCostUsd = (current.runtimeReportedCostUsd ?? 0) + turn.runtimeReportedCostUsd;
    if (turn.toolExecutionMs !== undefined)
      current.toolExecutionMs = (current.toolExecutionMs ?? 0) + turn.toolExecutionMs;
    current.wallMs += turn.wallMs;
    current.error ||= turn.error;
    stages.set(key, current);
  }
  // Explicit allowlists, not object spreads: even a malformed or legacy state must
  // never turn prompt/tool/evidence fields into the machine-readable export.
  const roleUsage = Object.fromEntries(roles.map((r) => [r, {
    ...Object.fromEntries(keys.map((key) => [key, state.usage[r]?.[key] ?? 0])),
    ...(state.usage[r]?.runtimeReportedCostUsd !== undefined ? { runtimeReportedCostUsd: state.usage[r].runtimeReportedCostUsd } : {}),
    ...(state.usage[r]?.toolExecutionMs !== undefined ? { toolExecutionMs: state.usage[r].toolExecutionMs } : {}),
    ...(state.usage[r]?.providerRetries !== undefined ? { providerRetries: state.usage[r].providerRetries } : {}),
  }]));
  const total = Object.fromEntries(keys.map((key) => [key, sum(roles.map((role) => state.usage[role]?.[key] ?? 0))])) as Record<(typeof keys)[number], number>;
  const accountedCost = total.costUsd as number;
  const toolExecutionMs = roles.some((r) => state.usage[r].toolExecutionMs !== undefined)
    ? sum(roles.map((r) => state.usage[r].toolExecutionMs ?? 0)) : null;
  const runtimeReportedCostUsd = roles.some((r) => state.usage[r].runtimeReportedCostUsd !== undefined)
    ? sum(roles.map((r) => state.usage[r].runtimeReportedCostUsd ?? 0)) : null;
  const cost = state.budget ? {
    committedUsd: state.budget.committedUsd,
    pendingUsd: state.budget.pendingUsd,
    reservations: state.budget.reservations,
    settled: state.budget.settled,
    refused: state.budget.refused,
    abandoned: state.budget.abandoned ?? 0,
    abandonedUsd: state.budget.abandonedUsd ?? 0,
    overruns: state.budget.overruns ?? 0,
    overrunUsd: state.budget.overrunUsd ?? 0,
    /** Reservations aren't invoices; interrupted requests can be conservatively charged by the budget guard. */
    accountedVersusCommittedUsd: accountedCost - state.budget.committedUsd,
    runtimeReportedVersusCommittedUsd: runtimeReportedCostUsd === null ? null : runtimeReportedCostUsd - state.budget.committedUsd,
  } : null;
  const success = state.outcome === "success";
  const reviewApproved = success && state.reviews.some((r) => r.verdict === "approve");
  return {
    schemaVersion: 1,
    outcome: state.outcome && validOutcomes.has(state.outcome) ? state.outcome : "in_progress",
    completed: success,
    reviewApproved,
    wallMs: state.durationMs ?? null,
    perRole: roleUsage,
    perStageAndRole: [...stages.values()].sort((a, b) => a.stage.localeCompare(b.stage) || a.role.localeCompare(b.role)),
    // FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47: null when no role recorded recovery (older state files), so "never retried" and "not measured" stay distinguishable.
    totals: { ...total, runtimeReportedCostUsd, toolExecutionMs, providerRetries: roles.some((r) => state.usage[r]?.providerRetries !== undefined) ? sum(roles.map((r) => state.usage[r]?.providerRetries ?? 0)) : null },
    time: {
      modelTurnWallMs: sum((state.turns ?? []).map((x) => x.wallMs)),
      verificationWallMs: sum(state.verifications.map((v) => v.durationMs)),
      /** Pure model latency and tool execution time cannot be inferred from aggregate turn wall time. */
      pureModelLatencyMs: null,
      toolExecutionMs,
    },
    verification: {
      runs: state.verifications.length,
      failed: state.verifications.filter((v) => !v.passed).length,
      // Iteration resets for each verify/repair cycle; a new review round's
      // initial verification must not count as a repair. Legacy records with
      // missing iteration are explicitly unknown rather than guessed.
      repairsAttempted: state.verifications.every((v) => Number.isSafeInteger(v.iteration) && (v.iteration ?? -1) >= 0)
        ? state.verifications.filter((v) => (v.iteration ?? 0) > 0).length : null,
    },
    review: {
      rounds: state.reviews.length,
      revisions: state.reviews.filter((r) => r.verdict === "revise").length,
    },
    compactions: Object.fromEntries(roles.map((r) => [r, { completed: state.compactions?.[r] ?? 0, failed: state.compactionFailures?.[r] ?? 0 }])),
    cost,
    costPerCompletedAssignmentUsd: success ? accountedCost : null,
    timePerCompletedAssignmentMs: success ? state.durationMs ?? null : null,
    costPerReviewApprovedAssignmentUsd: reviewApproved ? accountedCost : null,
    limitations: [
      "Cost is guard-accounted or provider/registry-runtime-reported, not independently invoiced.",
      "Turn wall time includes tool execution; provider-only latency is unavailable. Tool time is measured only when execution events are available.",
      "Interrupted requests may be charged in budget but absent from settled role totals.",
    ],
  };
}


// Always account a turn even if the provider promise rejects after spending
// tokens. No model text or request payload is inspected or persisted here.
export async function observeTurn<T>(
  invoke: () => Promise<T>,
  after: (result: T | undefined, rejected: boolean, wallMs: number) => Promise<void>,
): Promise<T> {
  const started = Date.now();
  let result: T | undefined;
  let completed = false;
  try {
    result = await invoke();
    completed = true;
    return result;
  } finally {
    await after(result, !completed, Math.max(0, Date.now() - started));
  }
}
