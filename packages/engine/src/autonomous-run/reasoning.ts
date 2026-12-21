/*
FNXC:AutonomousRunReasoning 2026-12-21-02:00:
Operator requirement: begin with inexpensive reasoning settings and increase reasoning effort when reviews stall, regressions persist, or the coder reports a specification conflict; measure whether escalation improves acceptance relative to its incremental cost.
Adaptive mode walks an ordered ladder of Pi thinking levels one rung per trigger and never steps down; the live coder session is switched in place (AgentSession.setThinkingLevel, clamped to the model's capabilities). Planner and reviewer always use the first rung (see the 02:11 note).
Fixed mode (a single --thinking level) is unchanged and stays available as the baseline for controlled comparisons.
Every escalation records its trigger, the effective level and the run's cost at that moment, and usage is attributed per level, so a report can show the incremental cost of escalation.

FNXC:AutonomousRunReasoning 2026-12-21-02:11:
Independent review of the first cut: escalating the reviewer changed the judge that decides acceptance (and a deeper reviewer finding more issues looked like a stall, escalating again), so only the coder escalates; planner and reviewer stay on the first rung in both arms of a comparison.
At most one escalation per review cycle (cycle = number of reviews recorded so far), so one bad round cannot climb the whole ladder and each escalation is attributable to one trigger.
A conflict claim escalates when it is handed to the reviewer, not each time the coder repeats it.
Usage is attributed to the level the session actually runs at after Pi clamps it to the model; an escalation that does not change the effective coder level is recorded as a no-op.
Each escalation records the review cycle it happened in and, once known, the verdict of the first review of work done at the new level (and whether a conflict claim was confirmed), so acceptance after escalation can be measured.
Incremental cost cannot be read off one run: the cost after an escalation includes work the cheap level would also have done; estimate it from paired fixed/auto runs or from per-call cost differences in usageByRoleLevel.
A resumed run keeps its persisted policy and rung; conflicting --thinking flags on resume are reported as an event, not applied.

FNXC:AutonomousRunReasoning 2026-12-21-02:21:
Second review: a claim escalation (made before its review is recorded) and a stall escalation after that review fell into different cycles, so the coder could climb two rungs without a turn in between and both were credited with the same review.
An escalation is now blocked while an earlier effective escalation is still waiting for the review that judges it; blocked triggers are persisted in `suppressed`.
No-op escalations (the live coder's effective level did not change) still advance the rung but neither block later escalations nor count as escalations in the report.
An escalation's outcome is the final disposition of the review that judges it ("tradeoff_required" when that review pauses the run); escalations still pending at an operator decision are closed as "operator-decision".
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
  /** Total run cost (USD) when the escalation happened (cost after it is NOT the incremental cost; see the module notes). */
  costUsdBefore: number;
  /** Reviews recorded when the escalation happened. */
  cycle: number;
  /** Round number of the first review that judges work done at the new level. */
  firstReviewAfter: number;
  /** Verdict of that review, filled in when it is recorded. */
  outcome?: string;
  /** For conflict-claim escalations: whether the reviewer confirmed the claim. */
  claimConfirmed?: boolean;
  /** The effective coder level did not change (clamped by the model, or no live coder could be switched). */
  noop?: boolean;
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
  /** Index into ladder of the coder's current level (planner and reviewer always use ladder[0]). */
  rung: number;
  escalations: ReasoningEscalation[];
  /** Usage attributed to the effective thinking level each turn ran at ("off" when none was set). */
  usageByLevel: Record<string, LevelUsage>;
  /** Same, keyed "<role>@<level>", so per-call cost by role and level can be compared across runs. */
  usageByRoleLevel?: Record<string, LevelUsage>;
  /** Triggers that fired while an escalation was still awaiting its review (at most one effective escalation is judged at a time). */
  suppressed?: Array<{ at: string; trigger: EscalationTrigger; cycle: number; detail: string }>;
}

/** The effective escalation still waiting for the review that judges it, if any. `reviewsRecorded` = reviews in state. */
export function pendingEscalation(state: ReasoningState, reviewsRecorded: number): ReasoningEscalation | undefined {
  return state.escalations.find((e) => !e.noop && e.outcome === undefined && e.firstReviewAfter > reviewsRecorded);
}

/** No-op when a live coder exists and its effective level did not change (or it could not be switched). Without a live coder the next coder starts at the new level. */
export function escalationIsNoop(hasLiveCoder: boolean, effectiveBefore: string | undefined, effectiveAfter: string | undefined): boolean {
  return hasLiveCoder && (effectiveAfter === undefined || effectiveAfter === effectiveBefore);
}

/** Record a newly recorded review's disposition against the escalations it judges; a review also settles the claim of a conflict escalation made at its handoff. */
export function noteEscalationOutcomes(state: ReasoningState, round: number, disposition: string, claimConfirmed?: boolean): void {
  for (const e of state.escalations) {
    if (e.firstReviewAfter === round && e.outcome === undefined) e.outcome = disposition;
    if (e.trigger === "conflict-claim" && e.firstReviewAfter === round + 1 && claimConfirmed !== undefined && e.claimConfirmed === undefined) e.claimConfirmed = claimConfirmed;
  }
}

/** Close escalations still awaiting a review when an operator decision restarts the review sequence: later reviews judge the decision, not the escalation. */
export function closePendingEscalations(state: ReasoningState, disposition = "operator-decision"): void {
  for (const e of state.escalations) if (e.outcome === undefined) e.outcome = disposition;
}

/** Escalations that changed the coder's effective level (the report counts only these). */
export function effectiveEscalations(state: ReasoningState): ReasoningEscalation[] {
  return state.escalations.filter((e) => !e.noop);
}

/** `--thinking` value: a known level (case-insensitive) or "auto"; throws on anything else. */
export function normalizeThinkingFlag(value: string): ThinkingLevelName | "auto" {
  const v = value.trim().toLowerCase();
  if (v === "auto" || (THINKING_LEVELS as readonly string[]).includes(v)) return v as ThinkingLevelName | "auto";
  throw new Error(`unknown thinking level "${value}" (use auto|${THINKING_LEVELS.join("|")})`);
}

/** Whether explicit run options name a different policy than the persisted one (resume). */
export function policyDiffers(state: ReasoningState, thinkingLevel: string | undefined, ladder: readonly string[] | undefined): boolean {
  if (ladder?.length) return state.mode !== "adaptive" || state.ladder.join(",") !== ladder.join(",");
  if (thinkingLevel) return state.mode !== "fixed" || state.ladder[0] !== thinkingLevel;
  return false;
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
The streak is per verify/repair loop (it restarts after each review round); failures separated by a review are a review problem, which the stall trigger covers.
*/
export function persistentRegression(kinds: ReadonlyArray<"tests" | "differential" | "pass">): boolean {
  const n = kinds.length;
  if (n < 2) return false;
  const last = kinds[n - 1]!;
  if (last === "pass" || kinds[n - 2] !== last) return false;
  // Exactly the second consecutive failure of this kind (once per streak).
  return n < 3 || kinds[n - 3] !== last;
}
