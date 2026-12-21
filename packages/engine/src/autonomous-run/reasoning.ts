/*
FNXC:AutonomousRunReasoning 2026-12-21-02:00:
Operator requirement: begin with inexpensive reasoning settings and increase reasoning effort when reviews stall, regressions persist, or the coder reports a specification conflict; measure whether escalation improves acceptance relative to its incremental cost.
Adaptive mode walks an ordered ladder of Pi thinking levels one rung per trigger and never steps down; the live coder session is switched in place (AgentSession.setThinkingLevel, clamped to the model's capabilities) and later reviewer sessions start at the current rung. The planner always uses the first rung.
Fixed mode (a single --thinking level) is unchanged and stays available as the baseline for controlled comparisons.
Every escalation records its trigger, the effective level and the run's cost at that moment, and usage is attributed per level, so a report can show the incremental cost of escalation.
*/

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelName = (typeof THINKING_LEVELS)[number];

/** `--thinking auto` ladder: cheap first, escalate twice at most. */
export const DEFAULT_THINKING_LADDER: ThinkingLevelName[] = ["low", "medium", "high"];

export type EscalationTrigger = "review-stall" | "persistent-regression" | "conflict-claim";

export interface ReasoningEscalation {
  at: string;
  trigger: EscalationTrigger;
  detail: string;
  from: string;
  to: string;
  /** Level the live coder session actually uses after clamping to the model, when a coder session existed. */
  effectiveCoderLevel?: string;
  /** Total run cost (USD) when the escalation happened: cost after it is the incremental cost of escalating. */
  costUsdBefore: number;
}

export interface LevelUsage {
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ReasoningState {
  mode: "fixed" | "adaptive";
  ladder: string[];
  /** Index into ladder of the current level for coder and reviewer. */
  rung: number;
  escalations: ReasoningEscalation[];
  /** Usage attributed to the thinking level each turn ran at ("default" when no level was set). */
  usageByLevel: Record<string, LevelUsage>;
}

/** Validate an ordered ladder: known levels, strictly increasing effort, at least two rungs. */
export function normalizeLadder(levels: readonly string[]): ThinkingLevelName[] {
  const ladder = levels.map((l) => l.trim().toLowerCase()).filter(Boolean);
  for (const level of ladder) {
    if (!(THINKING_LEVELS as readonly string[]).includes(level)) throw new Error(`unknown thinking level "${level}" (use ${THINKING_LEVELS.join("|")})`);
  }
  if (ladder.length < 2) throw new Error("a thinking ladder needs at least two levels, e.g. low,medium,high");
  for (let i = 1; i < ladder.length; i++) {
    if (THINKING_LEVELS.indexOf(ladder[i] as ThinkingLevelName) <= THINKING_LEVELS.indexOf(ladder[i - 1] as ThinkingLevelName)) throw new Error(`thinking ladder must increase in effort: ${ladder.join(",")}`);
  }
  return ladder as ThinkingLevelName[];
}

export function initialReasoningState(thinkingLevel: string | undefined, ladder: readonly string[] | undefined): ReasoningState {
  return ladder?.length
    ? { mode: "adaptive", ladder: [...ladder], rung: 0, escalations: [], usageByLevel: {} }
    : { mode: "fixed", ladder: thinkingLevel ? [thinkingLevel] : [], rung: 0, escalations: [], usageByLevel: {} };
}

export function currentLevel(state: ReasoningState): string | undefined {
  return state.ladder[state.rung];
}

/** One rung up; undefined when fixed or already at the top. Pure: returns the new rung. */
export function nextRung(state: ReasoningState): number | undefined {
  return state.mode === "adaptive" && state.rung < state.ladder.length - 1 ? state.rung + 1 : undefined;
}

/*
FNXC:AutonomousRunReasoning 2026-12-21-02:00:
A regression "persists" when the same check (tests, or the behavioral differential) fails on two consecutive verifications within one verify/repair loop: one failed repair at the cheap level is tolerated, the second triggers escalation, once per streak.
*/
export function persistentRegression(kinds: ReadonlyArray<"tests" | "differential" | "pass">): boolean {
  const n = kinds.length;
  if (n < 2) return false;
  const last = kinds[n - 1]!;
  if (last === "pass" || kinds[n - 2] !== last) return false;
  // Exactly the second consecutive failure of this kind (once per streak).
  return n < 3 || kinds[n - 3] !== last;
}
