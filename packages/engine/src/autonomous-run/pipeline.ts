/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * `fn run` — one-shot autonomous coding pipeline: repository + natural-language assignment in, verified and independently reviewed branch (optionally a pull request) plus a report out, with no human intervention.
 * Lifecycle: prepare workspace -> inspect -> plan -> implement -> verify/repair loop -> independent review (revise loop) -> commit to a dedicated branch -> push / PR -> report.
 * Design decisions:
 * - Runs standalone (no PostgreSQL task store, dashboard or scheduler) so it works from a plain checkout; it uses the controller transport for all model turns.
 * - The controller, not the coder, decides success: it runs the verification command itself and a separate reviewer session (optionally a different model) must approve the diff.
 * - Every phase transition is persisted to `<runDir>/state.json` and `events.jsonl`, so a crashed or interrupted run can be inspected and resumed (`fn run --resume <runId>`).
 * - Nothing is pushed unless asked (`--push` / `--pr`), and only verified + approved work is pushed. Pushes never force.
 * - Untrusted repository commands require a verified OS sandbox; unsupported command families are refused until their full process trees can use that boundary.
 */
import { prepareNodeRuntime, type SandboxRuntime } from "./runtimes.js";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { credentialValues, openExchangeRecorder, type ExchangeRecorder } from "./exchange-recorder.js";
import { createRoleAgent, emptyUsage, type AgentRole, type AgentTurnResult, type ModelRef, type RoleAgent, type RoleAgentFactory, type UsageTotals } from "./agents.js";
import { BUDGET_OVERRUN, BUDGET_REFUSAL, BudgetGuard, type BudgetOptions, type BudgetSnapshot } from "./budget.js";
import { matchesPullRepository, createPullRequest, fetchPullRequest, findOpenPullRequest, pullRequestMismatch } from "./github.js";
import { detectCommands, inspectRepository, listRepositoryFiles, type RepoInspection } from "./inspect.js";
import { formatEndpoint, interfaceCoveragePrompt, specEndpoints, testSources, uncoveredEndpoints } from "./interface-coverage.js";
import { criterionEvidenceCategories, criterionProbeEvidenceProblem, resolveProbeCitations, isTrivialCommand, ranNoTests, classifyVerification, operatorVerifierAuthorized } from "./probes.js";
import { assessmentEvidenceGap, reviewAssessmentGapReasons, reviewAssessmentGaps } from "./review-assessment.js";
import { buildRepoMap } from "./repomap.js";
import { SpendingPolicyError, assertSpendingPolicy, customProviderHosts } from "./spending-policy.js";
import { startEgressFilter, untrustedChildEnv, type EgressFilter } from "./child-network.js";
import { workerPython, commandSandbox, runSandboxed, sandboxEnv, type SandboxCapability } from "./sandbox.js";
import { MAX_CONCURRENT_RUNS, RUN_LIMITS, WORKER_CGROUP_NAME, WORKER_LIMITS, admitRun, bindRunGroup, retireRunGroup, withRunScope, type RunGroup, type WorkerLimits } from "./worker-limits.js";
import { tailText, type CommandResult } from "./process.js";
import {
  CODER_SYSTEM_PROMPT, plannerSystemPrompt, PROBE_REVIEW_ADDENDUM, REVIEWER_SYSTEM_PROMPT, baseReferenceNote, probeLocationNote, redesignPrompt,
  STANDARD_CRITERIA, DIFFERENTIAL_CRITERION, FRONTEND_CRITERION, differentialRepairPrompt, explicitReviewerVerdict, extractJson, conflictAssessmentRequest, conflictRefutedPrompt, decisionResumePrompt, completeReviewAssessmentPrompt,
  blockedVerificationPrompt, codingPrompt, PROBE_EVIDENCE_NOTE, probeEvidenceRequest, compactionAnchor, malformedReviewRequest, parsePlan, parseReview, parseStatus, planningPrompt, recoveryPrompt, repairPrompt, repairHistoryNote, reviewPrompt, revisionPrompt, statusNudgePrompt,
  type CriterionResult, type IncompleteAssessment, type Plan, type PriorFindingCheck, priorFindingNote, type ReversalGuard, type ReviewVerdict, reversalNote, scopeRepairPrompt, verifierCorrectionPrompt } from "./prompts.js";
import { candidateSnippet, ensureDriverPython, formatDifferentialReport, formatDifferentialSpec, normalizeDifferentialSpec, reproCommand, runDifferential, vacuityProblem, type DifferentialSpec } from "./differential/runner.js";
import { createPythonEnv, isPythonProject } from "./python-env.js";
import { browserReviewAddendumFor, browserToolingProblem, evidenceRequest, frontendRefusal, mergeEvidenceRetry, runBrowserReview, frontendCriteriaGuide, setupFrontend, type BrowserReviewRecord, type FrontendState } from "./browser-review.js";
import { renderReport } from "./report.js";
import { runStatus, unverifiedDeliveryEligibility, type RunStatus } from "./run-status.js";
import { credentialExposures } from "./publication-credentials.js";
import { executionMetrics, observeTurn, usageDelta, type TurnMetric } from "./execution-metrics.js";
import { usageProgress } from "./progress.js";
import { planCorrectionPrompt, planDiagnostics } from "./plan-quality.js";
import { executionWaves, parsePlanTasks, TASK_GRAPH_GUIDE, taskGraphDiagnostics, type PlanTask } from "./task-graph.js";
import { ConcurrentSessionFault, runStagedTasks, StagedTaskFailure, type StagedEffects, type TaskProgress } from "./staged-tasks.js";
import { MAX_REPLANS, runStagedWithReplanning, type ReplanRecord } from "./replan.js";

/** A coder turn that failed on a session-level fault (worker calls still malformed, or a response still truncated), recoverable in a fresh session. */
function isCoderSessionFault(error: unknown): boolean {
  return error instanceof RunFailure && error.outcome === "failed" && error.recoverable !== false && error.failureClass !== "auth"
    && /^coder model error: (?:invalid worker command|incomplete provider response)/.test(error.message);
}

/** Upper bound for --parallel-tasks: concurrent coder sessions share the run's sandbox limits and spending guard. */
export const MAX_PARALLEL_TASKS = 4;
import { decideInheritance, loadParent, parentContextSection, type Inheritance } from "./inherit.js";

/**
 * FNXC:AutonomousRunPlanning 2026-12-23-09:57:
 * Task-graph problems for the plan gate. "required" demands a non-empty graph; "advisory" checks a graph only when the planner gave one.
 */
export function planTaskGraphProblems(plan: Plan, mode: "advisory" | "required"): string[] {
  const raw = extractJson(plan.raw)?.tasks;
  const { tasks, problems } = parsePlanTasks(raw);
  if (!tasks.length && !problems.length) return mode === "required" ? ["decompose the plan into tasks with ids, dependsOn, deliverables and acceptance"] : [];
  return [...problems, ...(problems.length ? [] : taskGraphDiagnostics(tasks, plan.files))];
}
import { buildRequirementInventory, capacityFailure, inventoryPlanningSection, isTraced, normalizeObligations, planGate, structureFailure } from "./requirement-inventory.js";
import { reviewVerdictBudget } from "./review-capacity.js";
/** FNXC:AutonomousRunPlanning 2026-12-23-05:54: bounded plan corrections; each sees every current problem, and an unchanged problem set ends planning early. */
const MAX_PLAN_CORRECTIONS = 2;
export const DEFAULT_MAX_REPAIRS = 6;
/**
 * FNXC:AutonomousRunVerification 2026-12-23-23:28:
 * Bound on replacing an inadequate non-operator verifier (exit 0 without recognizable test or static-analysis evidence) in one run, interruptions included.
 * Each replacement is the repository's detected verify command or one planner correction turn; the bound keeps a planner that keeps naming unrecognizable verifiers from looping.
 */
export const MAX_VERIFIER_REPLACEMENTS = 2;
export const MAX_CODER_SESSION_RECOVERIES = 2;
import { createRequirements, assertRequirementMapping, withReviewAssessments, withOperatorProof, type RequirementRecord } from "./requirement-trace.js";
import { assertOperationalSpace, validateRepositorySpec } from "./operational-preflight.js";
import { appendEventLine, replaceCheckpoint } from "./checkpoint-store.js";
import { persistCandidateSnapshot, type CandidateDelivery, type CandidateDisposition } from "./candidate-store.js";
import { acquireRunLease, type RunLease } from "./run-lease.js";
import { partitionReviewDiff } from "./review-diff.js";
import { ADJUDICATOR_SYSTEM_PROMPT, adjudicationRequest, checkClaim, quotesSpecification, DISPUTE_GUIDE, disputeChallengePrompt, freezeFinding, MAX_DISPUTES, parseDisputeClaim, parseRulings, settledFindingsNote, settledRuling, upheldCorrectionPrompt, SPEC_CHECK_OBJECTION, isSpecCheck, coderDisputes, type DisputeRecord, type SpecCheckResume } from "./disputes.js";
import { consistencyNote, contestedCriteria, isDistinguished, parseDistinctions, reconciliationRequest, requirementConflicts, settledJudgements, type RequirementConsistency } from "./spec-fidelity.js";
import { detectRepairStagnation, detectReviewStagnation, measureFailure, failureSignature, findingKey, type RepairAttempt, type ReviewRoundSnapshot, type StagnationDiagnostic } from "./stagnation.js";
import { detectUnchangedFailingRepair } from "./redundant-repair.js";
import { assessFindings, formatFindingIssue, formatResolutionIssue, isBlocking, isResolvableJudgment, needsRecheck, recheckPrompt, validateFindings, type FindingsAssessment, type PendingJudgment, type ReviewFinding } from "./findings.js";
import { classifyProviderError, providerFailureNeedsCorrection, type ProviderFailureBasis, type ProviderFailureClass } from "./provider-errors.js";
import { canonicalJson, collectProvenance, commitTrailers, engineRevision, type EngineBuildStamp, type InvokerIdentity, type ProvenanceManifest } from "./provenance.js";
import { closePendingEscalations, currentLevel, escalationIsNoop, initialReasoningState, nextRung, noteEscalationOutcomes, pendingEscalation, persistentRegression, policyDiffers, type EscalationTrigger, type LevelUsage, type ReasoningState } from "./reasoning.js";
import { decisionAmendment, decisionSchema, interruptId, parseTradeoffClaim, renderTradeoff, validateDecision, type OperatorDecision, type PendingInterrupt, type TradeoffClaim, type TradeoffReport } from "./tradeoff.js";
import { judgeBehavior, observeBehavior, operatorChecks as suppliedOperatorChecks, type BehaviorEvidence } from "./behavior-evidence.js";
import { behaviorRuntimePreflight, requiresBehaviorNodeRuntime } from "./behavior-runtime.js";
import { operatorEnvironments, type OperatorEnvironments } from "./operator-env.js";
import { assertScope, checkSourceTree, sourceScopeViolations, type SourceScope } from "./source-scope.js";
import { classifyViolations, describeExpansion, effectiveChanges, isProtectedPath, type ScopeGrant } from "./scope-policy.js";
import { approvalFingerprint, isCurrentApprovalFingerprint, stagedCandidate, binaryDiffAgainstBase, changedFiles, commitApprovedPatch, commitFingerprint, commitWorkTreeSnapshot, diffAgainstBase, diffFingerprint, git, gitOk, ignoredInputs, objectsDirOf, outgoingContent, parseGitHubRepo, prepareDeliveryClone, prepareWorkspace, mirrorDeliveredCommit, pushBranch, remoteBranchHead, reviewView, snapshotBase, treeMatchesBase, workTreeFingerprint, type IgnoredInputs, type Workspace } from "./workspace.js";

export type RunPhase = "preparing" | "planning" | "coding" | "verifying" | "reviewing" | "committing" | "delivering" | "done";
/** "tradeoff_required": paused for an operator decision on a confirmed requirement conflict (see tradeoff.ts); the candidate is preserved and resumable with --decision. */
/*
FNXC:AutonomousRunReviewFindings 2026-12-21-09:16:
review_escalated: the reviewer rejected the change but the controller found no substantiated grounds the coder can act on (every reproducible finding was refuted after one re-check), or the only remaining grounds are judgment findings the reviewer escalated to the operator.
The rejection is not converted into an approval: the change is committed locally, never pushed, and the report lists the findings and their validation.
*/
/*
FNXC:AutonomousRunStagnation 2026-12-21-09:33:
stalled: a repair or review loop stopped making measurable progress (unchanged or oscillating patch, the same failure or substantiated finding repeating, open problems not decreasing); see stagnation.ts.
It is terminal: resuming would spend inference on the same loop.
*/
export type RunOutcome = "success" | "failed" | "blocked" | "unapproved" | "review_escalated" | "stalled" | "budget_exhausted" | "timed_out" | "tradeoff_required";

export interface AutonomousRunOptions {
  repo: string;
  task: string;
  /** Root for run directories. Default: ~/.fusion/runs */
  runsRoot?: string;
  runId?: string;
  branch?: string;
  baseBranch?: string;
  /** Exact full commit ID from which to create the candidate branch. A resume inherits and verifies the original value. */
  baseCommit?: string;
  verifyCommand?: string;
  installCommand?: string;
  sourceScope?: SourceScope;
  models?: Partial<Record<AgentRole, ModelRef>>;
  thinkingLevel?: string;
  /** Adaptive reasoning: ordered thinking levels, starting cheap and escalating on review stalls, persistent regressions and conflict claims (see reasoning.ts). Only the coder escalates; planner and reviewer run at the first rung. Replaces thinkingLevel. */
  thinkingLadder?: string[];
  maxRepairIterations?: number;
  maxReviewRounds?: number;
  /** Per agent turn wall-clock limits. */
  coderTurnTimeoutMs?: number;
  plannerTurnTimeoutMs?: number;
  maxToolCallsPerTurn?: number;
  verifyTimeoutMs?: number;
  skipReview?: boolean;
  /** Per-run Python virtual environment for Python repositories (default true); false uses the worker system interpreter. */
  isolatePython?: boolean;
  /** "probe" (default): reviewer gets shell/write tools in a disposable copy of the workspace. "static": read-only reviewer on the workspace itself. */
  reviewMode?: "probe" | "static";
  /** Browser-enabled review of planner-declared frontends (default true); false is the no-browser baseline (see browser-review.ts). */
  browserReview?: boolean;
  /** P-07: approved Node/package manager sandbox runtime, enabled by default. */
  sandboxRuntime?: boolean;
  /** Ranked repository map for planner and coder (default true); false is the pre-map baseline (see repomap.ts). */
  repoMap?: boolean;
  /** Token budget for the repository map (default 1024, Aider's default). */
  repoMapTokens?: number;
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-09:57:
   * Dependency-aware plan decomposition (task-graph.ts). "off" (default) leaves planning exactly as before; "advisory" asks for tasks and checks them when present; "required" makes a valid task graph part of the plan gate.
   */
  taskGraph?: "off" | "advisory" | "required";
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
   * "staged" runs the plan's tasks one coder turn each in dependency order, verifying each before the next (staged-tasks.ts); it needs a task graph and otherwise falls back to "single", the default whole-plan coder turn.
   */
  taskExecution?: "single" | "staged";
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:14:
   * Evidence-driven replanning for staged execution (replan.ts): how many times a staged task failure with evidence may send the unverified remainder of the task graph back to the planner (0..MAX_REPLANS). 0 (default) keeps the failure as before.
   */
  maxReplans?: number;
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:36:
   * Parallel waves for staged execution (staged-tasks.ts): the unverified tasks of one wave (independent, disjoint deliverables) run their coder turns concurrently, at most this many at a time (2..MAX_PARALLEL_TASKS), each in its own coder session in the run's workspace; one verification covers the wave. Unset or 1 keeps the sequential path.
   */
  parallelTasks?: number;
  /** How to invoke agent-browser (test seam; default $FUSION_AGENT_BROWSER, the bundled dependency, then PATH). */
  agentBrowser?: { command: string; args: string[] };
  /** Application-level spending guard shared by every role (see budget.ts). */
  budget?: BudgetOptions;
  /** FNXC:AutonomousRunProvider 2026-12-22-20:10: absolute file for `--record-exchanges` (controller-side provider body capture; exchange-recorder.ts). A resumed run continues the file stored in state. */
  recordExchanges?: string;
  /** Wall-clock limit for the whole run; agent turns and commands are clamped to the remaining time. */
  maxDurationMs?: number;
  push?: boolean;
  pr?: boolean;
  draftPr?: boolean;
  /**
   * FNXC:AutonomousRunDelivery 2026-12-23-18:07:
   * Operator direction (practical autonomous execution): meaningful work must not be discarded because comprehensive acceptance did not pass.
   * With --deliver-unverified (requires --push or --pr), a run that ends without verified approval but with a real change still commits it through the controller-owned delivery clone, pushes the run branch and, with --pr, opens it as a DRAFT pull request labelled unverified.
   * The run outcome is unchanged (failed, stalled, unapproved, ...): delivery never converts failed verification into success, never marks a PR ready and never merges.
   * Integrity gates still apply: source scope, protected-blob and filename checks, credentials isolation, and the browser-authorization boundary (an unapproved browser-reviewed tree is never committed).
   */
  deliverUnverified?: boolean;
  /**
   * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
   * Operator or CI cancellation (SIGINT/SIGTERM from Ctrl-C or a cancelled GitHub Actions job) must not lose the candidate.
   * When `signal` aborts, the run writes a final candidate snapshot (disposition "interrupted") and state checkpoint, then reports through `onCheckpoint` so the caller can exit. The run stays resumable; no outcome is recorded.
   */
  cancellation?: { signal: AbortSignal; onCheckpoint?: (result: { persisted: boolean; error?: string }) => void };
  /** Operator-provided differential spec (parsed JSON); authoritative over the planner's. */
  differentialSpec?: unknown;
  /** false disables planner-authored differential specs (baseline for controlled comparisons). Default true. */
  differential?: boolean;
  /** Operator decision (parsed JSON) answering the pending trade-off interrupt of a resumed run. */
  decision?: unknown;
  /** Test seam: interpreter with Hypothesis for the differential driver. */
  differentialDriverPython?: string;
  /** Test seam: replaces real model sessions. */
  agentFactory?: RoleAgentFactory;
  /** Run this one continues or re-attempts (recorded in provenance and commit trailers). */
  parentRunId?: string;
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:33:
   * With parentRunId: inherit the parent's plan (same task, scope and base, plan not refuted by execution) or its plan and controller evidence as planner context (inherit.ts). Never its workspace or candidate; `--resume` continues a run in place.
   */
  inheritFromParent?: boolean;
  /** The program that started the run (the CLI passes its name, version, entry and package directory); used for provenance and the resolution preflight. */
  invoker?: InvokerIdentity;
  /** Test seam: replaces the engine build stamp (null = unbundled). */
  engineBuildStamp?: EngineBuildStamp | null;
  onEvent?: (event: RunEvent) => void;
}

export interface RunEvent {
  at: string;
  phase: RunPhase;
  type: string;
  message: string;
  role?: AgentRole;
}

export interface VerificationRecord {
  iteration: number;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  passed: boolean;
  durationMs: number;
  outputTail: string;
  /** The command exited 0 but its output reports that no tests were collected or run, so it is not a pass. */
  noTests?: boolean;
  evidenceKind?: "tests" | "static" | "operator_custom" | "unsubstantiated";
  testCountProven?: boolean;
  evidenceNote?: string;
  /** The verifier, not the change, was inadequate: it exited 0 without recognizable evidence, so it was replaced instead of fed to the coder as a repair. */
  inadequateVerifier?: boolean;
}

export interface ReviewRecord {
  round: number;
  verdict: ReviewVerdict["verdict"];
  summary: string;
  issues: string[];
  criteria?: CriterionResult[];
  /** Set when this round assessed a coder conflict claim. */
  conflictGenuine?: boolean;
  conflictAssessment?: string;
  /** Structured findings after controller validation (absent for a legacy free-text verdict). */
  findings?: ReviewFinding[];
  /** Findings whose reproduction exited 0 on the candidate, from either pass of the round. */
  falsePositives?: ReviewFinding[];
  /** The reviewer was given one re-check turn this round. */
  recheck?: boolean;
  /** Why this round ended the run as review_escalated. */
  escalation?: string;
  /** SHA-256 of the diff this round reviewed (stagnation detection). */
  diffSha256?: string;
  /** Justified reversals of criteria an earlier round judged unmet on this same diff. */
  reversals?: Array<{ criterion: number; evidence: string }>;
  /** The controller's record of an assessment that stayed incomplete this round: unresolved criteria with reasons, and the confirmed findings routed to the coder despite it. */
  incompleteAssessment?: IncompleteAssessment;
  /** A verdict that stayed malformed after its restate, whose controller-confirmed findings were routed to the coder instead of escalating. */
  malformedRepair?: { problems: string[]; routedFindings: string[] };
  /** The round's requirement-consistency check (spec-fidelity.ts): conflicts, how they were reconciled, and what later rounds are told. */
  requirementConsistency?: RequirementConsistency;
  /** Controller re-runs of earlier confirmed reproductions on this round's candidate. */
  priorFindingChecks?: PriorFindingCheck[];
  /** Operator judgments held, unmet, while this round's confirmed defects go to the coder; they block approval and escalate once no confirmed defect remains (L1). */
  pendingJudgments?: PendingJudgment[];
  /** Escalated judgments given their one bounded autonomous resolution attempt this round, and the criteria that attempt covers (L1). */
  judgmentResolution?: { findings: string[]; criteria: number[] };
}

/** One controller-recorded reviewer probe as persisted for evidence audit (see RunState.reviewProbes). */
export interface ReviewProbeRecord {
  id: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Execution binding recorded by the controller; the probe copy's temporary root is omitted. */
  workspace?: { kind: "candidate" | "base_reference" | "unknown"; tree: string };
}

/** The probes one review() call's reviewer ran, and how that call ended. */
export interface ReviewProbeLogEntry {
  /**
   * 1-based ordinal of this reviewer session in state.reviewProbes; probe ids (P1, P2, ...) are unique only within one session.
   *
   * FNXC:AutonomousRunEvidence 2026-12-24-09:16:
   * A retried round (resume after an interruption, or a reviewer that failed and was re-run on the same candidate) starts a new reviewer session whose ids restart at P1, so round and fingerprint alone could resolve a citation to the wrong session's probe.
   * Decisions carry the session that produced them; an evaluator resolves cited ids within that session only.
   */
  session: number;
  /** The review round this call produced, or would have produced (state.reviews index + 1 at the time). */
  round: number;
  /** fp2 approval fingerprint of the exact candidate the reviewer was shown; equals approval.diffSha256 when this round approved. */
  candidateFingerprint?: string;
  /** started: registered when the session opened and refreshed at every checkpoint; still "started" after the run stopped means the process ended abruptly mid-review (the probes are those of the last checkpoint). */
  status: "started" | "completed" | "failed" | "interrupted";
  at: string;
  probes: ReviewProbeRecord[];
}

/** Upper bound on a persisted probe command, so a pathological command cannot bloat state.json. */
export const REVIEW_PROBE_COMMAND_CAP = 2000;

/** The controller's decision on one criterion assessment in one review pass (see RunState.reviewDecisions). */
export interface ReviewDecisionRecord {
  criterion: number;
  /** The judgement the decision applies to; null when the criterion was not assessed. */
  met: boolean | null;
  /** supported: the assessment stands; gap: incomplete, sent back to the reviewer; unsupported: a met judgement without qualifying executed evidence, treated as unmet. */
  decision: "supported" | "gap" | "unsupported";
  /** The exact reason the engine's evidence rule returned (review-assessment.ts, probes.ts). */
  reason?: string;
  /** Probe ids the assessment's evidence cites, resolvable against reviewProbes[].probes[].id for the same round and candidateFingerprint. */
  evidence: string[];
  /** Citations the controller resolved to other or several probes of the session (reviewer-declared sub-probe labels, ambiguous ids); absent when every citation is exactly the probe of that id. */
  resolved?: Array<{ cited: string; probes: string[] }>;
  /** Evidence categories the criterion names, as the rule used them (criterionEvidenceCategories). */
  categories: string[];
  /** True when the pass re-asked this criterion; other criteria carry the decision that stood during the pass. */
  asked?: boolean;
}

export interface ReviewDecisionLogEntry {
  round: number;
  /** The reviewer session (ReviewProbeLogEntry.session) whose answers and probes this pass judged; cited probe ids resolve within it. */
  session?: number;
  pass: "initial" | "completion-1" | "completion-2" | "completion-3" | "evidence-check" | "evidence-retry" | "final";
  candidateFingerprint?: string;
  /** Only on "final": the round's disposition (approve, review_escalated, stalled, tradeoff_required, revise = repair issued). */
  outcome?: string;
  /** Only on "final": the round's escalation reason, when it has one. */
  escalation?: string;
  /** Only on "final": controller-confirmed finding ids routed to the coder from an incomplete assessment (ReviewVerdict.incompleteAssessment). */
  routedFindings?: string[];
  at: string;
  criteria: ReviewDecisionRecord[];
}

export interface RunState {
  version: 1;
  /**
   * FNXC:AutonomousRunEvidence 2026-12-24-01:37:
   * Acceptance finding 3 and addendum (DealSpec#23 comments 8016220330, 8016262232): live run 51481197233 ended review_escalated and its reviewer probes (P1-P5) were persisted nowhere, so the escalation cause stayed inferred.
   * Every review call's controller-recorded probes (id, command, exit code, timed-out flag, workspace binding) are kept here with the reviewed candidate's fp2 fingerprint, so an independent evaluator can resolve every cited probe id from state.json alone.
   * Captured when the reviewer finishes or throws, and live by the cancellation checkpoint, so the record survives escalation, failure, cancellation and skipped delivery.
   */
  reviewProbes?: ReviewProbeLogEntry[];
  /**
   * FNXC:AutonomousRunEvidence 2026-12-24-01:53:
   * Acceptance criterion A6 (DealSpec#23 comment 8016486489): an evaluator must be able to verify that the engine took the decision it reports, not only recompute it.
   * Each review pass (initial assessment, each targeted completion, the executed-evidence check and its retry) persists the controller's per-criterion decision and the exact rule reason, with the reviewed candidate fingerprint; criterion texts stay in plan.acceptanceCriteria.
   *
   * FNXC:AutonomousRunEvidence 2026-12-24-02:04:
   * Acceptance reply 8016894041: a decision must be re-derivable, not only trusted.
   * Every entry lists every criterion with the probe ids its evidence cites and the categories the rule applied, including passes where nothing was missing.
   * A "final" entry per round records the controller's final per-criterion judgement and the round's disposition, tied to the same round and fingerprint.
   */
  reviewDecisions?: ReviewDecisionLogEntry[];
  /** Why the run ended as stalled. */
  stagnation?: StagnationDiagnostic;
  runId: string;
  runDir: string;
  task: string;
  /**
   * FNXC:AutonomousRunScope 2026-12-22-02:43:
   * The operator's original task, which the source scope is bound to. `task` grows an amendment for each operator decision (applyOperatorDecision), so a resumed run must check the scope against this text, not the amended one.
   * Absent on runs created before this field existed; `task` is then still the original.
   */
  operatorTask?: string;
  repo: string;
  requestedBaseCommit?: string;
  createdAt: string;
  updatedAt: string;
  phase: RunPhase;
  completedPhases: RunPhase[];
  workspace?: Workspace;
  inspection?: Pick<RepoInspection, "fileCount" | "isEmpty" | "detectedVerifyCommand" | "detectedInstallCommand" | "languages">;
  plan?: Plan;
  verifyCommand?: string;
  verifySource?: "operator" | "planner" | "detected";
  /** Non-operator verifiers rejected as inadequate, in order (see MAX_VERIFIER_REPLACEMENTS). */
  rejectedVerifiers?: string[];
  /** Replacement attempts spent on inadequate verifiers; persisted so an interruption cannot reset the bound. */
  verifierReplacements?: number;
  installCommand?: string;
  coderStatus?: { status: string; reason?: string };
  verifications: VerificationRecord[];
  reviews: ReviewRecord[];
  filesChanged: string[];
  commit?: string;
  pushed?: boolean;
  prUrl?: string;
  outcome?: RunOutcome;
  failureReason?: string;
  usage: Record<AgentRole, UsageTotals>;
  /** Redacted per-turn stage counters; optional for legacy saved runs. */
  turns?: TurnMetric[];
  models: Partial<Record<AgentRole, string>>;
  budget?: BudgetSnapshot & { maxOutputTokensPerCall: number; pricing: BudgetOptions["pricing"] };
  /** Canonical `--record-exchanges` file of this run; a resume keeps appending to it. */
  recordExchanges?: string;
  durationMs?: number;
  /** Per-run Python virtual environment, when one was created. */
  pythonEnv?: string;
  /** Read-only checkout of the base commit offered to the coder for differential checks (see snapshotBase). */
  baseSnapshot?: string;
  /** Redesign revisions already requested after a stalled review (at most one per run). */
  redesignRounds?: number;
  /** Behavioral differential configuration (see differential/runner.ts). */
  differential?: { source: "operator" | "planner"; spec?: DifferentialSpec; disabledReason?: string; selfCheck?: DifferentialSummary };
  /** One entry per differential run against the candidate. */
  differentials?: DifferentialSummary[];
  /** Requirement conflict awaiting an operator decision (LangGraph-style interrupt); cleared when a valid decision is applied. */
  interrupt?: PendingInterrupt;
  /** Every trade-off raised in this run, in order. */
  tradeoffs?: TradeoffReport[];
  /** Operator decisions applied on resume, in order. */
  decisions?: OperatorDecision[];
  /** Coder conflict claims the reviewer refuted (bounded by MAX_CONFLICT_CLAIMS). */
  conflictClaims?: number;
  /** BLOCKED conclusions sent back for workspace verification because rejected commands were never executed (at most one per run). */
  blockedChallenges?: number;
  /** FNXC:AutonomousRunDispute 2026-12-24-10:40: coder disputes of reviewer findings and their binding adjudications (disputes.ts). A `pending` record is adjudicated on restart; a settled one is never reopened. */
  disputes?: DisputeRecord[];
  /** BLOCKED answers to review findings sent back once for a structured dispute (at most one per run). */
  disputeChallenges?: number;
  /** Fresh coder sessions started after session-level faults (see coderTurn); at most MAX_CODER_SESSION_RECOVERIES per run. */
  coderSessionRecoveries?: number;
  /** Specified HTTP endpoints and those with no exercising candidate test at the last passing verification (interface-coverage.ts); at most one coder correction per run. */
  interfaceCoverage?: { endpoints: string[]; uncovered: string[]; corrections: number };
  /** Index into reviews where the current review sequence starts (after the last operator decision); round limits, grace and stall detection count from here. */
  reviewBase?: number;
  /** Thinking-level policy, escalations and per-level usage (see reasoning.ts). */
  reasoning?: ReasoningState;
  /** Set by applyOperatorDecision; the next coder session starts from the decision instead of the original coding prompt. */
  pendingDecision?: { interruptId: string; implementedAlready: boolean };
  /** Planner-declared frontend and the criteria that need browser evidence (see browser-review.ts). */
  frontend?: FrontendState;
  /** Repository map given to planner and coder, with its cost (see repomap.ts). */
  repoMap?: { text: string; tokens: number; tagCount: number; files: number; truncated?: boolean; seconds: number; topFiles: string[] } | { disabledReason: string };
  /** Completed context compactions per role (absent on state files written before 2026-12-21). */
  compactions?: Partial<Record<AgentRole, number>>;
  /** Failed or aborted context compactions per role. */
  compactionFailures?: Partial<Record<AgentRole, number>>;
  /** One entry per browser-enabled review round. */
  browserReviews?: BrowserReviewRecord[];
  /** Position in the implement-verify-review loop; written before each step so an interrupted run continues at that step (see LoopCursor). */
  cursor?: LoopCursor;
  /** Whether a failed run may be resumed (`resumeDisposition`); absent on success and on state files written before 2026-12-21. */
  failureRecoverable?: boolean;
  /** Provider failure class when the run ended on a model/provider error (see provider-errors.ts); a policy refusal is terminal. */
  failureClass?: ProviderFailureClass;
  /** Which provider signal decided `failureClass` and what the session's refusal guard did (Pi retries vetoed, requests refused before transport). */
  failureEvidence?: { basis: ProviderFailureBasis; detail?: string; retriesSuppressed?: number; requestsBlocked?: number };
  provenance?: ProvenanceSummary;
  /** One entry per resume of this run, in order. */
  resumes?: ResumeRecord[];
  /** Delivery the operator asked for when the run started; a resume inherits it (see `inheritResumeOptions`). Absent on state files written before 2026-12-21. */
  delivery?: { push: boolean; pr: boolean; draftPr: boolean; deliverUnverified?: boolean };
  /** How the delivered commit relates to acceptance: "verified" (approved and verified) or "unverified" (--deliver-unverified; outcome is not success). */
  deliveredAs?: "verified" | "unverified";
  /** "candidate" when the run failed on candidate quality (verification or the differential still failing after the repair budget), which keeps it eligible for unverified draft delivery; absent for every other failure, which is an execution failure (run-status.ts). */
  failureKind?: "candidate";
  /** Why a publication (verified or unverified) was refused by a delivery protection: credential material, source scope, protected blobs, browser authorization, remote or pull-request integrity. A refused publication is an execution failure (run-status.ts). */
  deliveryRefused?: string;
  /** Execution, verification, review and delivery status and the delivery outcome, derived from this state at the end of each process (run-status.ts). Absent on states written before the delivery contract. */
  status?: RunStatus;
  /** OS sandbox used for reviewer reproductions on the latest start or resume, and whether the operator allowed running them without one. */
  commandSandbox?: { kind: SandboxCapability["kind"]; reason?: string; allowUnsandboxed: boolean; limits?: { cgroup: "v1" | "v2" } & WorkerLimits & { run?: WorkerLimits; maxConcurrentRuns?: number } };
  /** Fingerprint of the change the reviewer approved (or, with review disabled, that verification passed); commit and delivery refuse a workspace that no longer matches it. */
  scopeDigest?: string;
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
   * Staged execution: verified tasks with the fingerprints of their files (kept across failures, resumes and replans), the task in progress, and whether the staged phase finished.
   */
  taskProgress?: TaskProgress;
  stagedTask?: string;
  stagedComplete?: boolean;
  /** Accepted replans, in order (replan.ts); their count is the budget already spent on resume. */
  replans?: ReplanRecord[];
  /** How this run inherited from its parent (inherit.ts), recorded at planning. */
  inherited?: { parentRunId: string; mode: Inheritance["mode"]; reasons: string[] };
  /**
   * FNXC:AutonomousRunScope 2026-12-23-09:44:
   * Files the controller granted inside the operator's expansion envelope (scope-policy.ts), in grant order. Persisted so resume, approval, commit and the delivery clone all check the same effective scope; the operator scope and its digest never change.
   */
  scopeGrants?: ScopeGrant[];
  /** Stable review obligations; reviewer citations are not independent proof. */
  requirements?: RequirementRecord[];
  behaviorEvidence?: BehaviorEvidence;
  /**
   * FNXC:AutonomousRunApproval 2026-12-23-23:27:
   * `diffSha256` holds a versioned lossless fingerprint (`fp2:sha256:<hex>`, workspace.ts `approvalFingerprint`) of the exact approved diff bytes; the field name is kept for checkpoint compatibility only.
   * An approval in any other format is never honored: resume discards it and requires a fresh review.
   */
  approval?: { tree?: string; diffSha256: string; round: number; at: string };
  /** The final gating verification, run on a clean checkout of the delivery commit (see verifyCleanSnapshot). */
  cleanVerification?: CleanVerification;
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-21-19:12:
 * Codex acceptance (F2): files ignored by the repository's .gitignore are neither fingerprinted nor delivered, so a workspace verification can pass only because of a file the delivered commit does not contain.
 * The verification whose pass gates delivery is therefore re-run on a clean checkout of exactly the delivery commit (base commit + approved patch, no ignored or untracked files), written from the controller-owned delivery clone's objects.
 * Generated dependency directories (node_modules, virtualenvs, caches) are not copied: the run's install command, if any, is re-run in the checkout so they are rebuilt from the delivered manifests. Inputs outside the tree are shared as-is and are not covered: the run's Python environment, package caches and toolchains.
 * Ignored inputs present in the workspace are listed in the state and report as excluded from what was delivered and from the clean verification.
 */
export interface CleanVerification {
  commit: string;
  dir: string;
  install?: { command: string; exitCode: number | null; timedOut: boolean };
  record: VerificationRecord;
  excluded: IgnoredInputs;
}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * Requirement: durable recovery of interrupted coder turns without duplicate execution of completed phases and without weakening independent verification or review.
 * Adapted from LangGraph's checkpointer (MIT; idea only, no code): state is checkpointed before each step of the loop, and a resumed run re-executes only the step that was interrupted.
 * - `code`: the coder instruction is stored verbatim and replayed in a fresh session after an interruption, prefixed with the assignment, the acceptance criteria and a note that the files on disk keep the interrupted turn's work.
 * - `verify`: verification runs again from scratch; `repairs` keeps the repair turns already used, so the repair limit spans interruptions.
 * - `review`: verification runs again (the workspace may have changed while the run was down), then a fresh independent reviewer reviews. A partial review is never reused.
 * Review round numbers and limits derive from the recorded reviews, so a resume never grants extra rounds.
 */
export interface LoopCursor {
  step: "code" | "verify" | "review";
  /** Step `code`: the coder instruction being executed. */
  prompt?: string;
  kind?: "initial" | "decision" | "revision" | "redesign" | "repair" | "task";
  /** Repair turns used by the current verification step. */
  repairs?: number;
  /** Step `verify`: patch hash and failure signature after each verification so far, so stagnation detection survives a resume. */
  attempts?: RepairAttempt[];
}

export interface ProvenanceSummary {
  /** Path of the machine-readable manifest (provenance.json in the run directory). */
  manifest: string;
  engineVersion?: string;
  engineRevision: string;
  taskSha256: string;
  configSha256: string;
  parentRunId?: string;
}

export interface ResumeRecord {
  at: string;
  /** Phase the interrupted attempt was in. */
  phase: RunPhase;
  /** How the previous attempt ended: its outcome, or "interrupted" when the process stopped without recording one (crash, kill, power loss). */
  previous: RunOutcome | "interrupted";
  reason?: string;
  /** Loop step the run continued at, when it was inside the implement-verify-review loop. */
  step?: LoopCursor["step"];
  /** Set when this resume discarded an approval recorded in an earlier fingerprint format (see `invalidateLegacyApproval`). */
  approvalInvalidated?: { round: number; reason: "legacy_fingerprint_format" };
}

export interface DifferentialSummary {
  passed: boolean;
  checked: number;
  seconds: number;
  error?: string;
  /** Driver/infrastructure failure (not attributable to the candidate's behavior). */
  infrastructureError?: boolean;
  /** Why the comparison could not detect changes, from the base outcome distribution. */
  vacuity?: string;
  /** Coder-facing summary: same evidence, replay snippet for the coder's checkout only (no base path). */
  coderText: string;
  /** Model-facing summary including counterexamples and repro command. */
  text: string;
  reportPath: string;
}

export interface AutonomousRunResult {
  state: RunState;
  reportPath: string;
}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * Requirement: explicitly distinguish recoverable interruptions from terminal failures.
 * Recoverable: the same run can succeed if resumed (time limit, spending limit, provider or infrastructure errors, unexpected exceptions). Terminal: resuming would repeat a judged outcome or weaken a gate (repairs exhausted, no changes, a modified base checkout, a workspace changed after approval).
 */
/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:26:
 * Recoverable: provider/model errors after Pi's retries, planner request failures, differential infrastructure errors, timeouts, spending limits and unexpected exceptions (git, filesystem, network); resuming re-checks every gate.
 * Terminal: outcomes that resuming could only change by weakening a gate (repairs exhausted, no changes, a modified differential base, an unconfirmable conflict claim, a workspace that no longer matches the approved change).
 *
 * FNXC:AutonomousRunProviderFailures 2026-12-21-05:56:
 * A provider policy refusal is terminal too: resuming would re-send the refused request. Other provider errors stay recoverable and carry their class (provider-errors.ts).
 */
class RunFailure extends Error {
  readonly recoverable: boolean;
  constructor(message: string, readonly outcome: RunOutcome = "failed", recoverable?: boolean, readonly failureClass?: ProviderFailureClass) {
    super(message);
    this.recoverable = recoverable ?? (outcome === "timed_out" || outcome === "budget_exhausted");
  }
}

/** FNXC:AutonomousRunDeliveryContract 2026-12-25-03:47: a failure of the candidate itself after the bounded repair loop, not of the execution; the run stays eligible for unverified draft delivery (run-status.ts). */
class CandidateFailure extends RunFailure {}

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-06:03:
 * State files written before provider failures were classified store a refusal as a recoverable "<role> model error: …"; classify that text so such a run (DealSpec DS-00 attempt ac01) cannot be resumed either.
 */
function effectiveFailureClass(state: Pick<RunState, "failureRecoverable" | "failureReason"> & Partial<Pick<RunState, "failureClass">>): ProviderFailureClass | undefined {
  if (state.failureClass) return state.failureClass;
  if (state.failureRecoverable && /^\w+ model error: /.test(state.failureReason ?? "")) return classifyProviderError(state.failureReason!);
  return undefined;
}

/** The role models a stored run recorded ("provider/model", or "default"), for the spending policy of a resume. */
function storedModels(runDir: string): AutonomousRunOptions["models"] {
  try {
    const stored = (JSON.parse(readFileSync(join(runDir, "state.json"), "utf8")) as { models?: Record<string, string> }).models ?? {};
    return Object.fromEntries(Object.entries(stored).filter(([, ref]) => ref.includes("/")).map(([role, ref]) => [role, { provider: ref.slice(0, ref.indexOf("/")), modelId: ref.slice(ref.indexOf("/") + 1) }]));
  } catch {
    return undefined;
  }
}

/*
FNXC:AutonomousRunRecovery 2026-12-21-13:34:
The CLI walkthrough found that `fn run --resume` dropped two parts of the original request.
Models: the spending policy checked the stored models while the sessions used `options.models`, so an API resume without models passed the policy on the run's (offline) models and then ran on the configured default provider, which can be paid through the environment proxy with no ceiling; the CLI always passed `{}`, so the fallback never applied and a model-less resume failed with a misleading error.
Delivery: a run started with --push was resumed without it, and delivery was silently skipped.
A resume now takes every role model it does not override from the stored run, and the same effective models drive the policy check and the sessions.
Delivery intent recorded at the start is sticky: a resume may add push/PR but never silently drops it.
*/
/** The options a resume actually runs with: role models not given fall back to the stored run's, and the stored delivery intent is kept. */
export function inheritResumeOptions(options: AutonomousRunOptions, prior: Pick<RunState, "delivery">, stored: AutonomousRunOptions["models"]): AutonomousRunOptions {
  const given = Object.fromEntries(Object.entries(options.models ?? {}).filter(([, ref]) => ref !== undefined));
  const models = { ...(stored ?? {}), ...given };
  const delivery = prior.delivery;
  return {
    ...options,
    ...(Object.keys(models).length ? { models } : {}),
    ...(delivery ? { push: Boolean(options.push || delivery.push || delivery.pr), pr: Boolean(options.pr || delivery.pr), draftPr: Boolean(options.draftPr || (delivery.pr && delivery.draftPr)) } : {}),
    // The unverified-delivery policy is inherited like the delivery target; an explicit choice on the resume (true, or false for --verified-only) wins.
    ...(delivery?.deliverUnverified !== undefined && options.deliverUnverified === undefined ? { deliverUnverified: delivery.deliverUnverified } : {}),
  };
}

/** A `--resume` of a run that may not continue; thrown before anything is saved. */
/** Controller-observed grounds override only an unsubstantiated-rejection escalation; a judgment escalation stays for the operator. */
function clearUnsubstantiated(v: ReviewVerdict): Pick<ReviewVerdict, "escalation" | "escalationKind"> {
  return v.escalationKind === "judgment" ? { escalation: v.escalation, escalationKind: v.escalationKind } : { escalation: undefined, escalationKind: undefined };
}

export class ResumeRefusedError extends Error {}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * Whether a stored run may be resumed, and why. A run without an outcome stopped mid-flight (crash or kill) and is resumable unless it reached `done`.
 * success, unapproved and blocked are terminal: resuming an unapproved run would grant review rounds beyond the limit. tradeoff_required resumes only with an operator decision (handled by the caller).
 * budget_exhausted resumes only once the operator raises the run's cap or ledger ceiling, because prior spend counts against it.
 */
export function resumeDisposition(state: Pick<RunState, "outcome" | "phase" | "failureRecoverable" | "failureReason"> & Partial<Pick<RunState, "completedPhases" | "failureClass" | "failureEvidence">>): { resumable: boolean; reason: string } {
  switch (state.outcome) {
    case undefined:
      return state.phase === "done" ? { resumable: false, reason: "the run already finished" } : { resumable: true, reason: `interrupted during ${state.phase}` };
    case "success":
      return { resumable: false, reason: "the run already succeeded" };
    case "unapproved":
      return state.completedPhases?.includes("reviewing") && !state.completedPhases.includes("committing")
        ? { resumable: true, reason: "the reviewer did not approve; resuming only finishes the local commit and never pushes" }
        : { resumable: false, reason: "the reviewer did not approve within the review round limit; resuming would grant extra rounds, so start a new run" };
    case "review_escalated":
      return state.completedPhases?.includes("reviewing") && !state.completedPhases.includes("committing")
        ? { resumable: true, reason: "the review was escalated to the operator; resuming only finishes the local commit and never pushes" }
        : { resumable: false, reason: "the review was escalated to the operator (unsubstantiated rejection or a judgment the operator must make); resolve it and start a new run" };
    case "stalled":
      return state.completedPhases?.includes("reviewing") && !state.completedPhases.includes("committing")
        ? { resumable: true, reason: "the review loop stalled; resuming only finishes the local commit and never pushes" }
        : { resumable: false, reason: `the run stopped making progress (${state.failureReason ?? "stalled"}); resuming would repeat the same loop, so change the assignment or approach and start a new run` };
    case "blocked":
      return { resumable: false, reason: `the coder reported the task blocked (${state.failureReason ?? "no reason"}); revise the assignment and start a new run` };
    case "tradeoff_required":
      return { resumable: true, reason: "waiting for an operator decision" };
    case "timed_out":
      return { resumable: true, reason: "the run's time limit was reached" };
    case "budget_exhausted":
      return { resumable: true, reason: "the spending limit was reached; prior spend counts against the run, so raise --max-cost-usd or the ledger ceiling to continue" };
    case "failed":
      if (providerFailureNeedsCorrection(effectiveFailureClass(state), state.failureEvidence?.detail, state.failureReason)) {
        return { resumable: false, reason: "provider credentials or the account quota need an explicit operator correction; do not resend the same request with unchanged authorization; retain the workspace and inspect provider billing before starting a new run" };
      }
      if (effectiveFailureClass(state) === "policy_refusal") return { resumable: false, reason: `the model provider refused the request on policy grounds (${state.failureReason ?? "no detail"}); Fusion does not retry, rephrase or reroute a refused request: review the assignment with the operator and start a new run` };
      return state.failureRecoverable
        ? { resumable: true, reason: `recoverable failure: ${state.failureReason ?? "unknown"}` }
        : { resumable: false, reason: `terminal failure: ${state.failureReason ?? "unknown"}; start a new run` };
  }
}

/** Signal name for an AbortSignal reason ("SIGTERM", "SIGINT", or "abort" when the caller gave none). */
function abortReasonName(reason: unknown): string {
  if (typeof reason === "string" && reason) return reason.slice(0, 40);
  if (reason instanceof Error && reason.message) return reason.message.slice(0, 40);
  return "abort";
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function defaultRunsRoot(): string {
  return process.env.FUSION_RUNS_DIR ?? join(homedir(), ".fusion", "runs");
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";
}

export function newRunId(task: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  return `${stamp}-${slugify(task).slice(0, 24)}-${randomBytes(2).toString("hex")}`;
}

export async function loadRunState(runDir: string): Promise<RunState> {
  const path = join(runDir, "state.json");
  try {
    const record = JSON.parse(await readFile(path, "utf8")) as RunState;
    if (!record || typeof record !== "object" || typeof record.runId !== "string" || typeof record.phase !== "string" ||
        !Array.isArray(record.completedPhases)) throw new Error("invalid checkpoint schema");
    return record;
  } catch {
    throw new Error(`cannot resume: checkpoint ${path} is missing, corrupt or unreadable; keep the workspace, budget ledger and remote branch intact and reconcile before retrying (the raw parse/error detail is intentionally withheld)`);
  }
}

/**
 * FNXC:AutonomousRunApproval 2026-12-23-23:27:
 * Operator requirement: approvals recorded before the lossless fingerprint format fail closed and require a fresh review; they are never migrated, because a legacy fingerprint cannot prove which bytes were approved.
 * Discards the approval and the review, commit and delivery phases it unlocked, so the resumed run reviews the candidate again before anything is committed or delivered.
 * The candidate itself is untouched. Returns the discarded approval's round, or undefined when the approval is absent or current.
 */
export function invalidateLegacyApproval(state: RunState): number | undefined {
  const approval = state.approval;
  if (!approval || isCurrentApprovalFingerprint(approval.diffSha256)) return undefined;
  state.approval = undefined;
  state.commit = undefined;
  state.completedPhases = state.completedPhases.filter((p) => !APPROVAL_DEPENDENT_PHASES.includes(p));
  if (APPROVAL_DEPENDENT_PHASES.includes(state.phase)) state.phase = "reviewing";
  // Re-enter the loop at its review step: the preserved candidate is verified again, then independently reviewed; the coder is not re-run on it.
  state.cursor = { step: "review" };
  // The fresh review is a new approval sequence: legacy review records cannot match current fingerprints, and their rounds must not consume the new sequence's limit.
  state.reviewBase = state.reviews.length;
  return approval.round;
}

const APPROVAL_DEPENDENT_PHASES: RunPhase[] = ["reviewing", "committing", "delivering", "done"];

/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Resolve a `--resume` argument: an absolute/relative run directory or a run id under the runs root.
 */
export function resolveRunDir(value: string, runsRoot = defaultRunsRoot()): string {
  if (existsSync(join(value, "state.json"))) return value;
  const candidate = join(runsRoot, value);
  if (existsSync(join(candidate, "state.json"))) return candidate;
  throw new Error(`No run found for "${value}" (looked in ${value} and ${candidate})`);
}

/** A missing, unexpected or invalid --decision; thrown before anything is saved so the operator can simply answer again. */
export class DecisionError extends Error {}

/** Once the reviewer has refuted this many coder conflict claims in a run, later CONFLICT statuses are treated as DONE. */
export const MAX_CONFLICT_CLAIMS = 2;

const PHASES_AFTER_PLANNING: RunPhase[] = ["coding", "verifying", "reviewing", "committing", "delivering", "done"];

/*
FNXC:AutonomousRunTradeoff 2026-12-21-01:26:
Applying a decision is pure and all-or-nothing (LangGraph validates a resume value before writing it): the decision is validated against the pending interrupt's alternatives, and any operator-permitted differential rules are validated with the spec, before a new state is returned.
The operator's ruling is recorded in the assignment and appended to each criterion the chosen alternative violates, so the fresh coder and every later reviewer judge against the decided requirement; acceptance is never relaxed without that recorded decision.
"reject" ends the run as failed; any other choice re-opens coding from the preserved candidate.
*/
export function applyOperatorDecision(state: RunState, raw: unknown, now = new Date()): RunState {
  const pending = state.interrupt;
  if (!pending) throw new DecisionError(`run ${state.runId} is not waiting for a decision`);
  let decision: OperatorDecision;
  try {
    decision = validateDecision(pending, raw, now);
  } catch (error) {
    throw new DecisionError(`invalid decision for ${pending.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const next = structuredClone(state);
  const report = pending.payload;
  next.interrupt = undefined;
  if (next.reasoning) closePendingEscalations(next.reasoning);
  if (decision.choice === "reject") decision.permitted = undefined;
  next.decisions = [...(next.decisions ?? []), decision];
  if (decision.choice === "reject") {
    next.outcome = "failed";
    next.failureReason = `operator rejected every alternative for requirement conflict ${pending.id}${decision.note ? `: ${decision.note}` : ""}`;
    return next;
  }
  const alternative = report.alternatives.find((a) => a.id === decision.choice)!;
  // An accepted behavior change must be described to the controller's differential; otherwise the fresh coder would be sent repairs that undo the operator's ruling.
  const differentialCriterion = (next.plan?.acceptanceCriteria.findIndex((c) => c.startsWith(DIFFERENTIAL_CRITERION)) ?? -1) + 1;
  // The coder-written `violates` list is not trusted alone: keeping a preserved candidate that failed the differential also needs rules.
  const keepsFailingCandidate = Boolean(report.differential) && decision.choice === report.implemented;
  if (next.differential?.spec && differentialCriterion > 0 && (alternative.violates.includes(differentialCriterion) || keepsFailingCandidate) && !decision.permitted?.length) {
    throw new DecisionError(`invalid decision for ${pending.id}: alternative ${decision.choice} gives up behavior preservation (criterion ${differentialCriterion}), so the decision needs "permitted" rules describing exactly which behavior changes are accepted`);
  }
  if (decision.permitted?.length) {
    const spec = next.differential?.spec;
    if (!spec) throw new DecisionError(`invalid decision for ${pending.id}: "permitted" needs an active differential spec`);
    try {
      next.differential!.spec = normalizeDifferentialSpec({ ...spec, permitted: [...(spec.permitted ?? []), ...decision.permitted] });
    } catch (error) {
      throw new DecisionError(`invalid decision for ${pending.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (next.plan) {
    for (const id of alternative.violates) {
      const criterion = next.plan.acceptanceCriteria[id - 1];
      if (criterion !== undefined) {
        next.plan.acceptanceCriteria[id - 1] = `${criterion} [Operator decision ${pending.id}: alternative ${decision.choice} accepted, with this consequence: ${alternative.consequences || alternative.description}]`;
        if (next.requirements) next.requirements = next.requirements.map(r => r.reviewIndex === id
          ? { ...r, criterion: next.plan!.acceptanceCriteria[id - 1]! } : r);
      }
    }
  }
  next.task = `${next.task}\n\n${decisionAmendment(report, decision)}`;
  next.completedPhases = next.completedPhases.filter((p) => !PHASES_AFTER_PLANNING.includes(p));
  next.outcome = undefined;
  next.failureReason = undefined;
  // The decision restarts coding from its own prompt; an older loop checkpoint or approval no longer describes the work.
  next.cursor = undefined;
  next.approval = undefined;
  next.pendingDecision = { interruptId: pending.id, implementedAlready: report.implemented === decision.choice };
  // A decision starts a new review sequence for a fresh coder: round limits, grace, stall detection and the redesign round count from here.
  next.reviewBase = next.reviews.length;
  next.redesignRounds = 0;
  return next;
}

/** Compile-check operator `when` expressions before anything is saved; a syntax error would otherwise surface only after the coder had worked. */
async function assertPermittedRulesCompile(rules: ReadonlyArray<{ id: string; when: string }>): Promise<void> {
  const script = "import json, sys\nfor rule in json.loads(sys.argv[1]):\n    try:\n        compile(rule['when'], '<when>', 'eval')\n    except SyntaxError as e:\n        print(rule['id'] + ': ' + str(e)); sys.exit(1)";
  const scratch = await mkdtemp(join(tmpdir(), "fusion-rule-"));
  const result = await workerPython(["-c", script, JSON.stringify(rules)], scratch, [], 30_000)
    .finally(() => rm(scratch, { recursive: true, force: true }));
  if (result.exitCode === null) throw new DecisionError(`cannot check permitted rules: worker Python did not run (${tailText(result.output, 300)})`);
  if (result.exitCode !== 0) throw new DecisionError(`invalid decision: permitted rule does not compile: ${tailText(result.output, 500)}`);
}

// FNXC:AutonomousRunBudget 2026-12-21-22:03: A ledger in another worker checkout is writable by that job.
// Pin the canonical authority before the first lease. An interrupted or missing binding must never reset shared spend.
function bindLedger(runDir: string, ledgerPath: string | undefined): string | undefined {
  const controller = realpathSync.native(runDir);
  const root = dirname(controller);
  const binding = join(controller, "ledger-binding.json");
  let ledger: string | undefined;
  if (ledgerPath !== undefined) {
    const absolute = resolve(ledgerPath);
    ledger = join(realpathSync.native(dirname(absolute)), basename(absolute));
    const file = lstatSync(ledger, { throwIfNoEntry: false });
    if (!ledgerPath || ledger === root || ledger.startsWith(root + "/") || /^\/(bin|lib64?|usr|proc|sys|dev)(\/|$)/.test(ledger) ||
        (file && (!file.isFile() || file.nlink !== 1))) {
      throw new SpendingPolicyError("ledger must be outside the runs directory and worker runtimes, in a trusted directory without links");
    }
  }
  const expected = JSON.stringify({ ledger: ledger ?? null });
  if (!existsSync(binding)) {
    if (existsSync(join(controller, "budget.json"))) throw new SpendingPolicyError("missing original ledger binding");
    writeFileSync(binding, expected, { flag: "wx", mode: 0o600 });
  }
  if (!lstatSync(binding).isFile() || readFileSync(binding, "utf8") !== expected ||
      (ledger && existsSync(join(controller, "budget.json")) && !existsSync(ledger))) {
    throw new SpendingPolicyError("resume must preserve the original ledger binding and ledger file");
  }
  return ledger;
}

export async function runAutonomousTask(requested: AutonomousRunOptions): Promise<AutonomousRunResult> {
  for (const n of [requested.maxRepairIterations, requested.maxReviewRounds, requested.maxToolCallsPerTurn]) {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) throw new Error("invalid autonomous loop limit");
  }
  const runsRoot = requested.runsRoot ?? defaultRunsRoot();
  const runId = requested.runId ?? newRunId(requested.task);
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(runId) || Object.hasOwn(Object.prototype, runId)) throw new Error("invalid run id");
  const runDir = join(runsRoot, runId);
  if (requested.repo) validateRepositorySpec(requested.repo);
  if (requested.baseCommit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(requested.baseCommit)) throw new Error("--base-commit must be a full 40- or 64-character hexadecimal commit ID");
  if (lstatSync(runDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("unsafe run directory");
  // Own the entire load/execute/save/reconcile lifecycle. Acquire BEFORE reading
  // the checkpoint so a second process cannot race the first into paid work.
  /*
  FNXC:AutonomousRunSpending 2026-12-22-19:20:
  A refused run must leave nothing behind: no clone and no run directory (spending-policy acceptance).
  The lease is a flock on the run directory, so the directory has to exist before the checkpoint is read and the policy is checked.
  When this call created the directory and every check refused before anything was written, it is removed again, while the lease is still held; rmdir never removes content, and a directory that existed before (a resume) is never touched.
  */
  const createdRunDir = !existsSync(runDir);
  await mkdir(runDir, { recursive: true });
  const lease = await acquireRunLease(runDir);
  try {
  const now = new Date().toISOString();
  const existing = existsSync(join(runDir, "state.json"));
  const prior = existing ? await loadRunState(runDir) : undefined;
  const boundBaseCommit = prior?.requestedBaseCommit ?? prior?.workspace?.baseCommit;
  if (boundBaseCommit && requested.baseCommit && requested.baseCommit.toLowerCase() !== boundBaseCommit.toLowerCase()) {
    throw new ResumeRefusedError(`run ${prior!.runId} is bound to base commit ${boundBaseCommit}; start a new run to use another base`);
  }
  if (prior) validateRepositorySpec(prior.repo);
  if (prior && (prior.runId !== runId || resolve(prior.runDir) !== resolve(runDir))) throw new Error("run directory identity changed");
  // FNXC:AutonomousRunRecovery 2026-12-21-13:34: every read-only refusal of a resume comes before the spending policy, so resuming a finished run reports why it cannot continue rather than a model or budget error.
  if (prior && !prior.interrupt && prior.decisions?.at(-1)?.choice === "reject") throw new DecisionError(`run ${prior.runId} was ended by the operator's rejection of requirement conflict ${prior.decisions.at(-1)!.interruptId}; start a new run instead`);
  if (prior?.interrupt && requested.decision === undefined) throw new DecisionError(`run ${prior.runId} is waiting for an operator decision on requirement conflict ${prior.interrupt.id}; see ${join(runDir, "tradeoff.md")} and resume with --decision`);
  if (prior && requested.decision === undefined) {
    const disposition = resumeDisposition(prior);
    if (!disposition.resumable) throw new ResumeRefusedError(`run ${prior.runId} cannot be resumed: ${disposition.reason}`);
  }
  // A resume runs on the models and delivery recorded at the start unless the operator overrides them; policy and sessions see the same options.
  const options = prior ? inheritResumeOptions(requested, prior, storedModels(runDir)) : requested;
  if (boundBaseCommit && !options.baseCommit) options.baseCommit = boundBaseCommit;
  /*
  FNXC:AutonomousRunRecovery 2026-12-21-13:48:
  Independent review of the resume fix: a decision resume still hit the spending policy before its own refusals ("not waiting for a decision", an invalid decision), and a model override on resume was never recorded, so the report and provenance named the wrong model and the next plain resume silently reverted.
  The decision is validated (pure, plus the read-only rule compile check) before the policy; a `reject` runs no model, so it needs no spending check.
  The effective models and delivery are written back to state on every resume.
  */
  if (requested.decision !== undefined && !prior) throw new DecisionError(`run ${runId} is not waiting for a decision`);
  const decided = prior && requested.decision !== undefined ? applyOperatorDecision(prior, requested.decision) : undefined;
  const decision = decided?.decisions!.at(-1);
  if (prior && decision?.choice !== "reject") await revalidateSavedPr(prior, Boolean(options.draftPr));
  if (decision?.permitted?.length) await assertPermittedRulesCompile(decision.permitted);
  if (decision?.choice !== "reject") {
    assertSpendingPolicy(options);
    if (!options.agentFactory && (!options.budget || [options.models?.planner, options.models?.coder, options.models?.reviewer]
      .some(m => !m || !["openai", "replay"].includes(m.provider) || !m.modelId.trim() || m.provider !== options.models?.planner?.provider ||
        // FNXC:AutonomousRunBudget 2026-12-25-21:51: a role on another model of the same provider is admitted only with its own price schedule (additionalPricing, checked by assertSpendingPolicy and the guard); a replay run stays single-model (one recording).
        (m.modelId !== options.models?.planner?.modelId && (m.provider === "replay" || !Object.hasOwn(options.budget?.additionalPricing ?? {}, `${m.provider}/${m.modelId}`)))) ||
      (options.models?.planner?.provider === "replay" &&
        (process.env.FUSION_ENABLE_REPLAY !== "1" || !process.env.FUSION_REPLAY_FILE ||
         !process.env.FUSION_REPLAY_CURSOR_FILE)))) {
      throw new SpendingPolicyError("fn run requires one explicitly priced model for every role; replay additionally requires FUSION_ENABLE_REPLAY=1, FUSION_REPLAY_FILE and FUSION_REPLAY_CURSOR_FILE. No implicit provider fallback.");
    }
  }
  await mkdir(runDir, { recursive: true });
  assertOperationalSpace(runDir);
  const recordedModels = Object.fromEntries(Object.entries(options.models ?? {}).map(([role, ref]) => [role, ref ? `${ref.provider}/${ref.modelId}` : "default"]));
  const recordedDelivery = { push: Boolean(options.push || options.pr), pr: Boolean(options.pr), draftPr: Boolean(options.pr && options.draftPr), ...(options.deliverUnverified !== undefined && (options.push || options.pr) ? { deliverUnverified: options.deliverUnverified } : {}) };
  const state: RunState = decided ?? prior
    ?? {
      version: 1, runId, runDir, task: options.task, operatorTask: options.task, repo: options.repo, createdAt: now, updatedAt: now,
      ...(options.baseCommit ? { requestedBaseCommit: options.baseCommit.toLowerCase() } : {}),
      phase: "preparing", completedPhases: [], verifications: [], reviews: [], filesChanged: [],
      usage: { planner: emptyUsage(), coder: emptyUsage(), reviewer: emptyUsage() },
      models: recordedModels,
      delivery: recordedDelivery,
    };
  if (prior) {
    // Roles the stored run recorded as "default" and the resume did not override stay "default".
    state.models = { ...state.models, ...recordedModels };
    state.delivery = recordedDelivery;
  }
  if (decision) {
    await replaceCheckpoint(join(runDir, "state.json"), state);
    await appendEventLine(join(runDir, "events.jsonl"), JSON.stringify({ at: decision.decidedAt, phase: state.phase, type: "decision", message: `${decision.interruptId}: ${decision.choice}` }), new Set());
    if (decision.choice === "reject") {
      const reportPath = join(runDir, "report.md");
      await writeFile(reportPath, renderReport(state));
      await writeFile(join(runDir, "execution-metrics.json"), `${JSON.stringify(executionMetrics(state), null, 2)}\n`).catch(() => {});
      return { state, reportPath };
    }
  }
  if (existing && options.decision === undefined) {
    if (state.outcome !== undefined || state.phase !== "preparing" || state.completedPhases.length) {
      (state.resumes ??= []).push({ at: now, phase: state.phase, previous: state.outcome ?? "interrupted", ...(state.failureReason ? { reason: state.failureReason } : {}), ...(state.cursor ? { step: state.cursor.step } : {}) });
    }
    state.outcome = undefined;
    state.failureReason = undefined;
    state.failureRecoverable = undefined;
    state.failureClass = undefined;
    state.failureKind = undefined;
    state.deliveryRefused = undefined;
    state.failureEvidence = undefined;
    const invalidatedRound = invalidateLegacyApproval(state);
    if (invalidatedRound !== undefined) {
      const last = state.resumes?.at(-1);
      if (last) last.approvalInvalidated = { round: invalidatedRound, reason: "legacy_fingerprint_format" };
    }
    // FNXC:AutonomousRunRecovery 2026-12-21-04:26: review finished without a recorded approval means the run ended unapproved; a later recoverable failure must not erase that, or a resume would push unapproved work.
    if (state.completedPhases.includes("reviewing") && !state.approval) state.outcome = state.stagnation?.phase === "review" ? "stalled" : state.reviews.at(-1)?.escalation || state.reviews.at(-1)?.pendingJudgments?.length || state.disputes?.some((d) => d.rulings?.some((r) => r.decision === "unresolved")) ? "review_escalated" : "unapproved";
  }
  return await new AutonomousRun(options, state, existing, lease).execute();
  } finally {
    if (createdRunDir) await rmdir(runDir).catch(() => {});
    await lease.release();
  }
}

/** Refusal for an approval whose fingerprint is not in the current lossless format; such an approval needs a fresh review, never a migration. */
const LEGACY_APPROVAL_REFUSAL = (action: string) => `refusing to ${action}: the recorded approval uses an earlier fingerprint format that cannot prove the exact approved bytes; resume the run to review the candidate again`;

/** Maximum extra review rounds granted beyond maxReviewRounds while findings converge. */
export const MAX_GRACE_REVIEW_ROUNDS = 2;

/*
FNXC:AutonomousRunReview 2026-12-20-23:55:
The third Assignment 2 run converged (10 -> 6 -> 2 legitimate findings) but hit the 3-round limit one fix short and was discarded as unapproved.
When the limit is reached, grant one extra revise-and-review round if the latest round has strictly fewer issues than the one before, up to MAX_GRACE_REVIEW_ROUNDS; a reviewer that keeps raising as many or more issues still stops at the limit.
*/
/** A review round as the convergence rules read it: verdict, grounds, and (when recorded) the per-criterion assessment. */
type RoundTrend = { verdict: string; issues: string[]; criteria?: ReadonlyArray<{ id: number; met: boolean }> };

/*
FNXC:AutonomousRunReview 2026-12-24-20:28:
Round 6 (live run 51557681503, M1 lane 8028960879): between rounds 1 and 2 the coder made criteria 2 and 8 met, yet the issue count stayed 3 -> 3, so the count-only rule called it a stall and sent a redesign instruction, which the coder answered with BLOCKED (N2).
A round that makes at least one previously unmet criterion met and leaves no previously met criterion unmet is progress: it is neither a stall (no redesign, no stall escalation) nor short of the grace rule (it converges like a shrinking issue count).
A swap (one criterion fixed, another broken) is not progress. Rounds without a recorded assessment keep the count rule. The round limit, MAX_GRACE_REVIEW_ROUNDS and detectReviewStagnation still bound every loop.

FNXC:AutonomousRunReview 2026-12-24-21:03:
Claude 1 review (DealSpec#23 8046270159): an extra grace round costs inference, so criteria progress converges for grantGraceRound only when the issue count also did not grow; a growing count with progress is exempt from the redesign but gets no grace round.
*/
export function criteriaProgress(previous: RoundTrend, latest: RoundTrend): boolean {
  if (!previous.criteria?.length || !latest.criteria?.length) return false;
  const metBefore = new Set(previous.criteria.filter((c) => c.met).map((c) => c.id));
  const metNow = new Set(latest.criteria.filter((c) => c.met).map((c) => c.id));
  const newlyMet = [...metNow].filter((id) => !metBefore.has(id));
  const newlyUnmet = [...metBefore].filter((id) => !metNow.has(id));
  return newlyMet.length > 0 && newlyUnmet.length === 0;
}

export function grantGraceRound(reviews: ReadonlyArray<RoundTrend>, maxRounds: number): boolean {
  if (maxRounds < 1 || reviews.length < 2) return false;
  if (reviews.length >= maxRounds + MAX_GRACE_REVIEW_ROUNDS) return false;
  const [previous, latest] = reviews.slice(-2);
  return latest!.verdict === "revise" && latest!.issues.length > 0 && (latest!.issues.length < previous!.issues.length || (latest!.issues.length === previous!.issues.length && criteriaProgress(previous!, latest!)));
}

/*
FNXC:AutonomousRunReview 2026-12-21-00:29:
Assignment 4b stalled at 4 -> 3 -> 3 findings and ended unapproved while each revision stacked another workaround; flat or growing findings are the signature of a wrong approach, not of a nearly finished one.
A stalled review triggers one redesign revision (redesignPrompt) per run; when the stall happens at the round limit it may use one grace round, still within maxRounds + MAX_GRACE_REVIEW_ROUNDS.
*/
export function reviewStalled(reviews: ReadonlyArray<RoundTrend>): boolean {
  if (reviews.length < 2) return false;
  const [previous, latest] = reviews.slice(-2);
  return latest!.verdict === "revise" && latest!.issues.length > 0 && latest!.issues.length >= previous!.issues.length && !criteriaProgress(previous!, latest!);
}

// FNXC:AutonomousRunDelivery 2026-12-21-22:02: Check saved delivery before resuming any paid work, and again at delivery.
async function revalidateSavedPr(state: RunState, draft: boolean): Promise<void> {
  if (state.prUrl === undefined) return;
  const ws = state.workspace;
  const gh = ws && parseGitHubRepo(ws.repo);
  if (!ws || !gh || !state.commit || !state.pushed || !matchesPullRepository(state.prUrl, gh)) {
    throw new RunFailure("saved pull request does not match the original delivery");
  }
  const saved = await fetchPullRequest(state.prUrl, state.runDir);
  const problems = pullRequestMismatch(saved, { ...gh, head: ws.branch, base: ws.baseBranch, commit: state.commit, draft });
  if (problems.length) throw new RunFailure(`refusing to resume saved pull request ${state.prUrl}: ${problems.join("; ")}`);
}

class AutonomousRun {
  private readonly factory: RoleAgentFactory;
  private readonly started = Date.now();
  private coder?: RoleAgent;
  /** Resume flags named a different thinking policy than the persisted one (reported, not applied). */
  private policyIgnored = false;
  private readonly budget?: BudgetGuard;
  private readonly deadline?: number;
  private candidateSnapshotWrite: Promise<void> = Promise.resolve();
  private candidateSnapshotQueued = false;
  private interrupted?: { signal: string; at: string };
  /** The reviewer of the review() call in progress, so its probes can be captured on completion, failure or interrupt (see RunState.reviewProbes). */
  private activeReview?: { reviewer: Pick<RoleAgent, "executedCommands">; entry: ReviewProbeLogEntry };
  /** Event logs whose tail this process already checked for a torn line (appendEventLine). */
  private readonly eventLogsChecked = new Set<string>();
  /** Session ordinal of the most recent reviewer session; the round's final decision is recorded after that session closed. */
  private lastReviewSession?: number;
  private interruptCheckpoint?: Promise<void>;
  /** Bounded publication failure text, kept for the candidate manifest even when the run's failure reason is overwritten later. */
  private deliveryError?: string;

  constructor(private readonly options: AutonomousRunOptions, private readonly state: RunState, private readonly resumed: boolean, private readonly lease: RunLease) {
    this.factory = options.agentFactory ?? createRoleAgent;
    if (options.maxDurationMs) this.deadline = this.started + options.maxDurationMs;
    // The policy is fixed at the first start; a resumed run keeps it (and its rung) so its escalation record stays coherent.
    if (state.reasoning && policyDiffers(state.reasoning, options.thinkingLevel, options.thinkingLadder)) this.policyIgnored = true;
    state.reasoning ??= initialReasoningState(options.thinkingLevel, options.thinkingLadder);
    if (options.budget) {
      const budgetOptions: BudgetOptions = {
        ...options.budget,
        ledgerPath: bindLedger(state.runDir, options.budget.ledgerPath),
        ...(options.models?.planner ? { authorizedModel: `${options.models.planner.provider}/${options.models.planner.modelId}` } : { additionalPricing: undefined }),
        runRecordPath: join(state.runDir, "budget.json"),
      };
      this.budget = new BudgetGuard(budgetOptions, state.runId, (snapshot) => {
        this.state.budget = { ...snapshot, maxOutputTokensPerCall: budgetOptions.maxOutputTokensPerCall, pricing: budgetOptions.pricing };
      });
      this.state.budget = { ...this.budget.snapshot(), maxOutputTokensPerCall: budgetOptions.maxOutputTokensPerCall, pricing: budgetOptions.pricing };
    }
  }

  /**
   * FNXC:AutonomousRunProvider 2026-12-22-20:10:
   * Opens the `--record-exchanges` capture before any model call. The path is stored in state so `--resume` continues the same file without restating it; restating a different file is refused (one run, one recording).
   * The provider key is passed as a secret that must never reach the file.
   */
  private async openExchangeRecording(ws: Workspace): Promise<void> {
    const requested = this.options.recordExchanges;
    const stored = this.state.recordExchanges;
    if (!requested && !stored) return;
    const model = this.options.models?.planner?.modelId;
    if (!model) throw new RunFailure("--record-exchanges needs an explicit model", "failed", false);
    try {
      const modelCallsSoFar = Object.values(this.state.usage).reduce((sum, usage) => sum + (usage?.modelCalls ?? 0), 0);
      const open = (path: string, modelId: string, storedPath?: string) => openExchangeRecorder({ path, ...(storedPath ? { stored: storedPath } : {}), model: modelId, runId: this.state.runId, resume: this.resumed, modelCallsSoFar, forbiddenRoots: [this.state.repo, ws.dir], secrets: [process.env.OPENAI_API_KEY, ...credentialValues()] });
      this.exchangeRecorder = open((requested ?? stored)!, model, stored);
      /*
      FNXC:AutonomousRunProvider 2026-12-25-21:12:
      A role on another model (a stronger reviewer) records to its own file beside the given one (exchanges.<model>.json), since a recording holds one model; the name is derived, so a resume continues the same files.
      */
      for (const role of ["coder", "reviewer"] as const) {
        const other = this.options.models?.[role]?.modelId;
        if (!other || other === model || this.extraRecorders.has(other)) continue;
        const path = this.exchangeRecorder.path.replace(/(\.json)?$/, `.${other.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
        this.extraRecorders.set(other, open(path, other, stored ? path : undefined));
      }
    } catch (error) {
      throw new RunFailure(error instanceof Error ? error.message : String(error), "failed", false);
    }
    this.state.recordExchanges = this.exchangeRecorder.path;
    await this.save();
    await this.emit("exchange-recording", `recording provider request and response bodies to ${this.exchangeRecorder.path}`);
  }

  /** Remaining wall-clock budget, clamped to `fallback`; throws once the run deadline has passed. */
  private clampToDeadline(fallback: number): number {
    if (this.deadline === undefined) return fallback;
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) throw new RunFailure(`maximum run duration (${Math.round((this.options.maxDurationMs ?? 0) / 60_000)} min) exceeded`, "timed_out");
    return Math.min(fallback, remaining);
  }

  private get runDir(): string {
    return this.state.runDir;
  }

  /**
   * FNXC:AutonomousRunScope 2026-12-23-09:44:
   * The scope every file gate checks: the operator scope with controller grants merged into `changes` (explicit operator entries win). Behavioral checks keep validating against the operator scope itself, so a grant can never authorize a behavior entry point.
   */
  private authorizedScope(): SourceScope {
    const scope = this.options.sourceScope!;
    return this.state.scopeGrants?.length ? { ...scope, changes: effectiveChanges(scope.changes, this.state.scopeGrants) } : scope;
  }

  /*
  FNXC:AutonomousRunRecovery 2026-12-23-22:59:
  The controller checkpoint (state.json) is the recovery authority: a resume decides from it which model turns, verifications and reviews already happened.
  It is written first and never waits on, or fails because of, a candidate snapshot. A snapshot ahead of the checkpoint meant a failed or slow private-Git staging (ENOSPC, a busy workspace) lost the record of a completed, paid turn, so a resume replayed it; the extra staging on every save also consumed run deadlines before the first model request (provider-errors refusal-after-deadline cases on 51442223775 and 51444156815).
  Candidate snapshots stay serialized and coalesced behind the checkpoint, are awaited on the failure path and once more at the end of the run, and report errors as candidate-checkpoint-error events.
  */
  private async save(): Promise<void> {
    this.lease.assertHeld();
    this.state.updatedAt = new Date().toISOString();
    // FNXC:AutonomousRunEvidence 2026-12-24-09:16: every checkpoint carries the open reviewer session's probes so far, so an abrupt stop mid-review (SIGKILL, host loss) keeps them.
    this.captureReviewProbes();
    await replaceCheckpoint(join(this.runDir, "state.json"), this.state);
    this.scheduleCandidateSnapshot();
  }

  /** Queue one candidate snapshot behind any in flight; at most one waits, so frequent checkpoints never pile up Git staging work. */
  private scheduleCandidateSnapshot(): void {
    if (this.candidateSnapshotQueued) return;
    this.candidateSnapshotQueued = true;
    this.candidateSnapshotWrite = this.candidateSnapshotWrite.then(async () => {
      this.candidateSnapshotQueued = false;
      try {
        await this.writeCandidateSnapshot();
      } catch (error) {
        await this.emit("candidate-checkpoint-error", error instanceof Error ? error.message.slice(0, 300) : "candidate snapshot failed").catch(() => {});
      }
    });
  }

  /** Awaited snapshot of the current state after queued ones finish; throws when it cannot be written. */
  private async persistCandidate(): Promise<void> {
    const persist = this.candidateSnapshotWrite.then(() => this.writeCandidateSnapshot());
    this.candidateSnapshotWrite = persist.catch(() => {});
    await persist;
  }

  /** Keep candidate bytes reconstructable without letting overlapping diff reads race. Only the lease holder writes into the run directory. */
  private async writeCandidateSnapshot(): Promise<void> {
    const workspace = this.state.workspace;
    if (!workspace || !existsSync(workspace.dir)) return;
    this.lease.assertHeld();
    await persistCandidateSnapshot({
      runDir: this.runDir,
      runId: this.state.runId,
      task: this.state.operatorTask ?? this.state.task,
      arm: "fusion",
      createdAt: this.state.createdAt,
      phase: this.state.phase,
      models: Object.fromEntries(Object.entries(this.state.models).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      modelConfig: {
        ...(this.state.budget ? { budget: this.state.budget as unknown as Record<string, unknown> } : {}),
        ...(this.state.reasoning ? { reasoning: this.state.reasoning } : {}),
        ...(this.state.verifyCommand ? { verifyCommand: this.state.verifyCommand } : {}),
        ...(this.state.installCommand ? { installCommand: this.state.installCommand } : {}),
        ...(this.state.scopeDigest ? { scopeDigest: this.state.scopeDigest } : {}),
        ...(this.state.delivery ? { delivery: this.state.delivery } : {}),
      },
      workspace,
      disposition: (this.state.outcome ?? (this.interrupted ? "interrupted" : "in_progress")) as CandidateDisposition,
      ...(this.state.commit ? { commit: this.state.commit } : {}),
      verification: this.state.verifications.map(({ command, exitCode, timedOut, passed }) => ({ command, exitCode, timedOut, passed })),
      reviews: this.state.reviews.map(({ round, verdict, summary, escalation }) => ({ round, verdict, summary, ...(escalation ? { escalation } : {}) })),
      ...(this.state.approval ? { approval: { diffSha256: this.state.approval.diffSha256, round: this.state.approval.round, at: this.state.approval.at, ...(this.state.approval.tree ? { tree: this.state.approval.tree } : {}) } } : {}),
      delivery: this.candidateDelivery(workspace),
      ...(this.interrupted ? { interrupted: this.interrupted } : {}),
    });
  }

  /**
   * FNXC:AutonomousRunDelivery 2026-12-23-22:55:
   * Publication state for the candidate manifest. A rejected push or refused PR is "failed" with its bounded reason, so an approved candidate can be identified and re-delivered from its preserved patch.
   */
  private candidateDelivery(ws: Workspace): CandidateDelivery {
    const requested = this.state.delivery ?? { push: this.options.push === true, pr: this.options.pr === true, draftPr: this.options.draftPr === true };
    const base = { requested, branch: ws.branch, baseBranch: ws.baseBranch, ...(this.state.deliveredAs ? { deliveredAs: this.state.deliveredAs } : {}), ...(this.state.prUrl ? { prUrl: this.state.prUrl } : {}) };
    if (!requested.push && !requested.pr) return { status: "not_requested", ...base };
    if (this.state.prUrl) return { status: "pr_opened", ...base };
    if (this.deliveryError) return { status: "failed", ...base, error: this.deliveryError };
    if (this.state.pushed) return { status: requested.pr && this.state.outcome ? "failed" : "pushed", ...base };
    return { status: this.state.outcome ? "skipped" : "pending", ...base };
  }

  /** Persist one review pass's per-criterion decisions (RunState.reviewDecisions) and mirror them in events.jsonl. Never throws. */
  private async recordReviewDecisions(pass: ReviewDecisionLogEntry["pass"], criteria: ReviewDecisionRecord[]): Promise<void> {
    try {
      const session = this.activeReview?.entry.session ?? this.lastReviewSession;
      const entry: ReviewDecisionLogEntry = { round: this.state.reviews.length + 1, ...(session ? { session } : {}), pass, ...(this.reviewedFingerprint ? { candidateFingerprint: this.reviewedFingerprint } : {}), at: new Date().toISOString(), criteria };
      (this.state.reviewDecisions ??= []).push(entry);
      const part = (d: ReviewDecisionRecord["decision"]) => criteria.filter((c) => c.decision === d);
      const gaps = [...part("gap"), ...part("unsupported")].map((c) => `${c.criterion} ${c.decision}${c.reason ? ` (${c.reason})` : ""}`);
      await this.emit("review-decisions", `round ${entry.round} ${pass}: supported ${part("supported").map((c) => c.criterion).join(", ") || "none"}${gaps.length ? `; ${gaps.join("; ")}` : ""}`.slice(0, 2000), "reviewer");
    } catch {
      // Evidence recording must never change the run's outcome.
    }
  }

  /** One decision record with the cited probe ids and the criterion's evidence categories. */
  private decision(criterion: number, met: boolean | null, decision: ReviewDecisionRecord["decision"], evidence: string | undefined, reason?: string): ReviewDecisionRecord {
    const text = this.state.plan?.acceptanceCriteria?.[criterion - 1] ?? "";
    const cited = [...new Set(evidence?.match(/\bP\d+\b/g) ?? [])];
    // FNXC:AutonomousRunEvidence 2026-12-24-10:20: N3 — a citation the controller resolved to anything other than exactly the probe of that id (a reviewer-declared sub-probe label, or an ambiguous one) is persisted with the probe ids it resolved to, so an evaluator resolves it the way the evidence rule did.
    const resolved = evidence && cited.length ? resolveProbeCitations(evidence, this.activeReview?.reviewer.executedCommands?.() ?? []).filter((c) => !(c.probes.length === 1 && c.probes[0]!.id === c.cited)).map((c) => ({ cited: c.cited, probes: c.probes.map((p) => p.id) })) : [];
    return { criterion, met, decision, ...(reason ? { reason } : {}), evidence: cited, ...(resolved.length ? { resolved } : {}), categories: criterionEvidenceCategories(text) };
  }

  /** Record the round's final per-criterion judgement and disposition (pass "final"); a repeated disposition of the same round replaces it. Never throws. */
  private recordFinalDecision(round: number, outcome: string, verdict: ReviewVerdict): void {
    try {
      const log = (this.state.reviewDecisions ??= []);
      const index = log.findIndex((e) => e.round === round && e.pass === "final");
      /*
      FNXC:AutonomousRunEvidence 2026-12-24-09:13:
      Integration with the review lane's incomplete-assessment repair (R-A): a criterion the controller left unresolved is a "gap" in the final entry with the controller's own reason (incompleteAssessment.gaps), not a supported unmet judgement, and the confirmed findings routed to the coder are named.
      */
      const gaps = new Map((verdict.incompleteAssessment?.gaps ?? []).map((g) => [g.criterion, g.reason]));
      const routed = verdict.incompleteAssessment?.routedFindings ?? [];
      const entry: ReviewDecisionLogEntry = { round, ...(this.lastReviewSession ? { session: this.lastReviewSession } : {}), pass: "final", ...(this.reviewedFingerprint ? { candidateFingerprint: this.reviewedFingerprint } : {}), at: new Date().toISOString(), outcome,
        ...(verdict.escalation && verdict.verdict === "revise" ? { escalation: verdict.escalation } : {}), ...(routed.length ? { routedFindings: routed } : {}),
        criteria: (verdict.criteria ?? []).map((c) => (gaps.has(c.id) ? this.decision(c.id, c.met, "gap", c.evidence, gaps.get(c.id)) : this.decision(c.id, c.met, "supported", c.evidence))) };
      if (index >= 0) log[index] = entry;
      else log.push(entry);
    } catch {
      // Evidence recording must never change the run's outcome.
    }
  }

  /** Decisions of the shared assessment rule (assessmentEvidenceGap) for `ids`, exactly as reviewAssessmentGaps applies it. */
  private assessmentDecisions(ids: readonly number[], assessments: ReadonlyMap<number, { id: number; met: boolean; evidence: string }>, probes: ReturnType<NonNullable<RoleAgent["executedCommands"]>>): ReviewDecisionRecord[] {
    const criteria = this.state.plan?.acceptanceCriteria ?? [];
    return ids.map((id) => {
      const assessment = assessments.get(id);
      if (!assessment) return this.decision(id, null, "gap", undefined, "the criterion was not assessed");
      const reason = assessmentEvidenceGap(criteria[id - 1] ?? "", assessment, probes, this.reviewedFingerprint ?? "");
      return this.decision(id, assessment.met, reason ? "gap" : "supported", assessment.evidence, reason);
    });
  }

  /** Record the active reviewer's probes in state.reviewProbes, with the given status (omitted: a checkpoint refresh that keeps the current status); a later capture of the same call replaces its entry. Never throws. */
  private captureReviewProbes(status?: ReviewProbeLogEntry["status"]): void {
    const active = this.activeReview;
    if (!active) return;
    try {
      const probes = (active.reviewer.executedCommands?.() ?? []).map((p) => ({
        id: p.id, command: p.command.slice(0, REVIEW_PROBE_COMMAND_CAP), exitCode: p.exitCode, timedOut: p.timedOut,
        ...(p.workspace ? { workspace: { kind: p.workspace.kind, tree: p.workspace.tree } } : {}),
      }));
      Object.assign(active.entry, { status: status ?? active.entry.status, at: new Date().toISOString(), probes });
      const log = (this.state.reviewProbes ??= []);
      if (!log.includes(active.entry)) log.push(active.entry);
    } catch {
      // Evidence capture must never change the run's outcome.
    }
  }

  /** Final candidate snapshot and state checkpoint after an interrupt signal; runs once and never throws. */
  private checkpointInterrupt(signal: string): Promise<void> {
    this.interruptCheckpoint ??= (async () => {
      this.interrupted = { signal, at: new Date().toISOString() };
      try {
        await this.emit("cancel-checkpoint", `received ${signal}; preserving the candidate and state for --resume`).catch(() => {});
        this.captureReviewProbes("interrupted");
        // save() writes state.json first and only queues the snapshot (checkpoint-first ordering); the cancel path must await the candidate bytes before the process exits.
        await this.save();
        await this.persistCandidate();
        this.options.cancellation?.onCheckpoint?.({ persisted: true });
      } catch (error) {
        this.options.cancellation?.onCheckpoint?.({ persisted: false, error: error instanceof Error ? error.message.slice(0, 300) : String(error) });
      }
    })();
    return this.interruptCheckpoint;
  }

  private async emit(type: string, message: string, role?: AgentRole): Promise<void> {
    const event: RunEvent = { at: new Date().toISOString(), phase: this.state.phase, type, message, ...(role ? { role } : {}) };
    this.options.onEvent?.(event);
    await appendEventLine(join(this.runDir, "events.jsonl"), JSON.stringify(event), this.eventLogsChecked);
  }

  private async enter(phase: RunPhase): Promise<void> {
    this.state.phase = phase;
    await this.save();
    await this.emit("phase", phase);
  }

  private async complete(phase: RunPhase): Promise<void> {
    if (!this.state.completedPhases.includes(phase)) this.state.completedPhases.push(phase);
    await this.save();
  }

  private done(phase: RunPhase): boolean {
    return this.state.completedPhases.includes(phase);
  }

  /** Thinking level for a new session: only the coder follows the current rung; planner and reviewer (the acceptance judge) stay on the first. */
  private levelFor(role: AgentRole): string | undefined {
    const reasoning = this.state.reasoning!;
    return role === "coder" ? currentLevel(reasoning) : reasoning.ladder[0];
  }

  /** Level each live agent runs at, for per-level usage attribution. */
  private readonly agentLevels = new WeakMap<RoleAgent, string>();

  /**
   * One rung up for the coder, at most once per review cycle. `judgedBy` is how many reviews from now judge work done at the new level:
   * 1 for stall/regression (the next review), 2 for a conflict claim escalated while being handed to the reviewer (that review judges the claim, the next one the escalated work).
   */
  private async escalate(trigger: EscalationTrigger, detail: string, judgedBy = 1): Promise<void> {
    const reasoning = this.state.reasoning!;
    const rung = nextRung(reasoning);
    if (rung === undefined) return;
    const cycle = this.state.reviews.length;
    const pending = pendingEscalation(reasoning, cycle);
    if (pending) {
      (reasoning.suppressed ??= []).push({ at: new Date().toISOString(), trigger, cycle, detail: detail.slice(0, 200) });
      await this.emit("reasoning-escalation-suppressed", `${trigger}: the ${pending.trigger} escalation to ${pending.to} has not been judged yet (review ${pending.firstReviewAfter}); ${detail.slice(0, 160)}`);
      await this.save();
      return;
    }
    const from = currentLevel(reasoning)!;
    reasoning.rung = rung;
    const to = currentLevel(reasoning)!;
    let effectiveCoderLevel: string | undefined;
    let before: string | undefined;
    if (this.coder) {
      before = this.agentLevels.get(this.coder);
      effectiveCoderLevel = this.coder.setThinkingLevel?.(to);
      if (effectiveCoderLevel !== undefined) this.agentLevels.set(this.coder, effectiveCoderLevel);
    }
    const noop = escalationIsNoop(Boolean(this.coder), before, effectiveCoderLevel);
    const costUsdBefore = Object.values(this.state.usage).reduce((sum, u) => sum + u.costUsd, 0);
    reasoning.escalations.push({
      at: new Date().toISOString(), trigger, detail: detail.slice(0, 300), from, to, ...(effectiveCoderLevel ? { effectiveCoderLevel } : {}),
      costUsdBefore, cycle, firstReviewAfter: cycle + judgedBy, ...(noop ? { noop } : {}),
    });
    await this.emit("reasoning-escalated", `${from} -> ${to} (${trigger}: ${detail.slice(0, 200)})${noop ? `; no effect on the live coder (effective level ${effectiveCoderLevel ?? "unchanged"})` : effectiveCoderLevel && effectiveCoderLevel !== to ? `; coder clamped to ${effectiveCoderLevel}` : ""}`);
    await this.save();
  }



  private async agent(role: AgentRole, systemPrompt: string, cwd: string, tools?: "coding" | "readonly", readOnly?: () => readonly string[], reviewerEvidence?: { candidateRoot: string; candidateTree: string; referenceRoots: readonly string[] }): Promise<RoleAgent> {
    const coding = role === "coder";
    const level = this.levelFor(role);
    const created = await this.factory({
      tools,
      role,
      cwd,
      systemPrompt,
      model: this.options.models?.[role],
      thinkingLevel: level,
      turnTimeoutMs: this.clampToDeadline(coding ? this.options.coderTurnTimeoutMs ?? 20 * 60_000 : this.options.plannerTurnTimeoutMs ?? 6 * 60_000),
      budget: this.budget,
      ...(this.exchangeRecorder ? { exchangeRecorder: this.extraRecorders.get(this.options.models?.[role]?.modelId ?? "") ?? this.exchangeRecorder } : {}),
      maxToolCallsPerTurn: this.options.maxToolCallsPerTurn ?? (coding ? 120 : tools === "coding" ? 80 : 40),
      env: this.childEnv(),
      readOnly,
      ...(role === "reviewer" && reviewerEvidence ? { reviewerEvidence } : {}),
      ...(this.runtime ? { runtime: this.runtime } : {}),
      onEvent: (event) => {
        if (event.type === "compaction") this.countCompaction(event.role, event.detail.startsWith("context compacted"));
        void this.emit(`agent-${event.type}`, event.detail, event.role);
      },
    });
    this.agentLevels.set(created, created.thinkingLevel?.() ?? level ?? "off");
    return created;
  }

  private addUsage(agent: RoleAgent, before: UsageTotals): void {
    const now = agent.usage();
    const total = this.state.usage[agent.role];
    total.inputTokens += now.inputTokens - before.inputTokens;
    total.cachedInputTokens += now.cachedInputTokens - before.cachedInputTokens;
    total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + (now.cacheWriteTokens ?? 0) - (before.cacheWriteTokens ?? 0);
    total.toolCalls += now.toolCalls - before.toolCalls;
    if (now.toolExecutionMs !== undefined)
      total.toolExecutionMs = (total.toolExecutionMs ?? 0) + now.toolExecutionMs - (before.toolExecutionMs ?? 0);
    // FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47: recovery requests are counted per role so run state, report and metrics show how often a run survived a provider failure.
    if (now.providerRetries !== undefined)
      total.providerRetries = (total.providerRetries ?? 0) + now.providerRetries - (before.providerRetries ?? 0);
    total.outputTokens += now.outputTokens - before.outputTokens;
    total.costUsd += now.costUsd - before.costUsd;
    if (now.runtimeReportedCostUsd !== undefined)
      total.runtimeReportedCostUsd = (total.runtimeReportedCostUsd ?? 0) + now.runtimeReportedCostUsd - (before.runtimeReportedCostUsd ?? 0);
    total.modelCalls += now.modelCalls - before.modelCalls;
    const level = this.agentLevels.get(agent) ?? "off";
    const reasoning = this.state.reasoning!;
    const add = (bucket: LevelUsage) => {
      bucket.modelCalls += now.modelCalls - before.modelCalls;
      bucket.inputTokens += now.inputTokens - before.inputTokens;
      bucket.outputTokens += now.outputTokens - before.outputTokens;
      bucket.costUsd += now.costUsd - before.costUsd;
    };
    add(reasoning.usageByLevel[level] ??= { modelCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
    add((reasoning.usageByRoleLevel ??= {})[`${agent.role}@${level}`] ??= { modelCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  }

  /** Prompt an agent, account usage, and turn hard failures into a RunFailure. */
  private async turn(agent: RoleAgent, prompt: string): Promise<AgentTurnResult> {
    this.lease.assertHeld();
    this.clampToDeadline(1);
    const before = agent.usage();
    const result = await observeTurn(
      () => agent.prompt(prompt),
      async (observed, rejected, wallMs) => {
        // A rejected provider promise may still have committed inference charges.
        this.addUsage(agent, before);
        (this.state.turns ??= []).push({ role: agent.role, stage: this.state.phase,
          wallMs, error: rejected || Boolean(observed?.error),
          ...usageDelta(before, agent.usage()), });
        await this.save();
      },
    );
    // Controller-observed accounting only, after durable checkpoint update.
    // It is advisory display; BudgetGuard remains the sole spending authority.
    await this.emit("usage", usageProgress(this.state, agent.role), agent.role);
    // FNXC:AutonomousRunProviderFailures 2026-12-21-07:54: the class comes from the turn's structured provider evidence when present (agents.ts), falling back to wording for runtimes that report only text.
    // FNXC:AutonomousRunProviderFailures 2026-12-21-08:20: a refusal the session guard latched is checked first and whatever the stop reason, so it cannot be relabelled as a budget stop, a resumable timeout or a recoverable error.
    const failure = result.failure ?? (result.error && result.stopReason === "error" ? { failureClass: classifyProviderError(result.error), basis: "message_text" as const } : undefined);
    const failureClass = failure?.failureClass;
    const recordEvidence = () => {
      if (!failure) return;
      const guard = agent.refusalGuard?.();
      this.state.failureEvidence = { basis: failure.basis, ...(failure.detail ? { detail: failure.detail } : {}), ...(guard?.retriesSuppressed ? { retriesSuppressed: guard.retriesSuppressed } : {}), ...(guard?.requestsBlocked ? { requestsBlocked: guard.requestsBlocked } : {}) };
    };
    // FNXC:AutonomousRunProviderFailures 2026-12-21-06:03: the refusal check precedes the deadline check, so a refusal arriving after the deadline is not relabelled as a resumable timeout.
    if (failureClass === "policy_refusal") {
      recordEvidence();
      await this.emit("provider-refusal", `${agent.role}: the provider refused the request on policy grounds; the run stops for operator review`, agent.role);
      throw new RunFailure(`${agent.role} provider refusal: ${result.error}`, "failed", false, failureClass);
    }
    if (result.error?.includes(BUDGET_OVERRUN)) {
      // FNXC:AutonomousRunBudget 2026-12-21-19:12: an actual cost above its reservation is recorded as an overrun (state.budget.overruns/overrunUsd, events.jsonl, report.md) and stops the run; the guard refuses every later request in this process.
      await this.emit("budget-overrun", `${agent.role}: ${result.error}`, agent.role);
      throw new RunFailure(`spending guard overrun: ${result.error}`, "budget_exhausted", undefined, "budget");
    }
    if (result.error?.includes(BUDGET_REFUSAL)) throw new RunFailure(`spending limit reached: ${result.error}`, "budget_exhausted", undefined, "budget");
    // FNXC:AutonomousRunProviderFailures 2026-12-21-05:56: a policy refusal is terminal and is never retried, rephrased or rerouted; other provider errors stay recoverable but classified.
    if (result.error && this.deadline !== undefined && Date.now() >= this.deadline) throw new RunFailure(`maximum run duration exceeded during ${agent.role} turn`, "timed_out");
    if (result.error || result.stopReason === "error" || result.stopReason === "aborted") {
      recordEvidence();
      throw new RunFailure(`${agent.role} model error: ${result.error}`, "failed", !providerFailureNeedsCorrection(failureClass, failure?.detail, result.error), failureClass);
    }
    return result;
  }

  /** Every sandboxed command of this run, including agent workers and behavioral observation, nests inside the run group admitted in startIsolation. */
  async execute(): Promise<AutonomousRunResult> {
    return withRunScope(() => this.executeInRunScope());
  }

  private runGroup?: RunGroup;

  // FNXC:AutonomousRunSandbox 2026-12-22-01:42: no push, PR or local success before verified worker cleanup.
  private async releaseWorkers(): Promise<void> {
    if (!this.runGroup) return;
    try {
      await retireRunGroup(this.runGroup);
      this.runGroup = undefined;
    } catch (error) {
      throw new RunFailure(`worker group cleanup failed: ${String(error)}`, "failed", false);
    }
  }

  private async executeInRunScope(): Promise<AutonomousRunResult> {
    let candidateTimer: NodeJS.Timeout | undefined;
    const interruptSignal = this.options.cancellation?.signal;
    const onInterrupt = () => { void this.checkpointInterrupt(abortReasonName(interruptSignal?.reason)); };
    if (interruptSignal?.aborted) onInterrupt();
    else interruptSignal?.addEventListener("abort", onInterrupt, { once: true });
    try {
      if (this.resumed) {
        const last = this.state.resumes?.at(-1);
        await this.emit("resume", `resuming after phases: ${this.state.completedPhases.join(", ") || "none"}${last ? ` (previous attempt: ${last.previous}${last.step ? `, continuing the ${last.step} step` : ""})` : ""}`);
        if (last?.approvalInvalidated) await this.emit("approval-invalidated", `the approval from ${last.approvalInvalidated.round ? `review round ${last.approvalInvalidated.round}` : "verification"} used an earlier fingerprint format that cannot prove the exact approved bytes; the candidate will be reviewed again before commit or delivery`);
      }
      await this.recordProvenance();
      await this.startIsolation();
      this.state.pythonEnv = undefined;
      if (this.policyIgnored) await this.emit("reasoning-options-ignored", `this run keeps its original thinking policy (${this.state.reasoning!.mode}: ${this.state.reasoning!.ladder.join(",") || "default"}, rung ${this.state.reasoning!.rung}); --thinking flags on resume are not applied`);
      const ws = await this.prepare();
      this.scheduleCandidateSnapshot();
      // Captures files a long coder turn writes between checkpoints; coalesced with checkpoint snapshots.
      candidateTimer = setInterval(() => this.scheduleCandidateSnapshot(), 2_000);
      candidateTimer.unref();
      assertOperationalSpace(ws.dir);
      await this.openExchangeRecording(ws);
      const scope = this.options.sourceScope;
      assertScope(scope, ws, this.state.operatorTask ?? this.state.task);
      if (!suppliedOperatorChecks(scope).length && !this.resumed) await this.emit("verification-basis", "spec-only: no operator behavioral checks; verification uses repository and generated tests plus internal review, and correctness is not independently established");
      const digest = sha256(canonicalJson(scope));
      if (this.resumed && (this.state.scopeDigest || this.state.plan) && this.state.scopeDigest !== digest) throw new RunFailure("source authorization missing or changed on resume");
      await checkSourceTree(ws, scope);
      this.state.scopeDigest = digest;
      await this.save();
      await this.updateProvenance({ baseBranch: ws.baseBranch, baseCommit: ws.baseCommit, branch: ws.branch });
      await this.isolateToolchain(ws);
      const inspection = await inspectRepository(ws.dir);
      await this.plan(ws, inspection);
      await this.implementVerifyReview(ws);
      await this.commit(ws);
      await this.updateProvenance({ candidateCommit: this.state.commit });
      await this.deliver(ws);
      await this.releaseWorkers();
      this.state.outcome ??= "success";
      await this.enter("done");
    } catch (error) {
      // Unexpected exceptions (git, filesystem, network) are treated as recoverable: resuming re-checks every gate.
      const failure = error instanceof RunFailure ? error : new RunFailure(error instanceof Error ? error.message : String(error), "failed", true);
      this.state.outcome = failure.outcome;
      this.state.failureReason = failure.message;
      if (failure.outcome === "failed") this.state.failureRecoverable = failure.recoverable;
      if (failure.failureClass) this.state.failureClass = failure.failureClass;
      if (failure instanceof CandidateFailure) this.state.failureKind = "candidate";
      await this.emit("failed", failure.message);
      // Preserve whatever the coder produced so the operator can inspect it.
      if (this.state.workspace && existsSync(this.state.workspace.dir)) {
        await this.persistCandidate().catch((persistError: unknown) => {
          this.state.failureReason = `${failure.message}; candidate persistence failed: ${persistError instanceof Error ? persistError.message : "unknown error"}`;
        });
        if (existsSync(join(this.runDir, "candidate.patch"))) await this.deliverUnverified(this.state.workspace, failure.message);
      }
    } finally {
      if (candidateTimer) clearInterval(candidateTimer);
      interruptSignal?.removeEventListener("abort", onInterrupt);
      // An interrupt checkpoint in flight must settle before the final save so the two writes cannot interleave.
      await this.interruptCheckpoint;
      // On failure also attempt cleanup before disposing other resources. Retain the original failure.
      try {
        await this.releaseWorkers();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.outcome = "failed";
        this.state.failureRecoverable = false;
        if (!this.state.failureReason?.includes(message)) this.state.failureReason = [this.state.failureReason, message].filter(Boolean).join(" / ");
        await this.emit("run-group", message).catch(() => {});
      }
      await this.coder?.dispose();
      // Release the run id's spending lease so a later resume (in this process or another) can take it; recorded spend stays.
      try {
        this.budget?.close();
      } catch (error) {
        await this.emit("budget-lease", `could not release the spending lease: ${error instanceof Error ? error.message : String(error)}`).catch(() => {});
      }
      if (this.egress && this.egress.refusedTotal() > this.egress.refusals.length) {
        await this.emit("egress-refused", `${this.egress.refusedTotal() - this.egress.refusals.length} further refused request(s) were counted but not recorded individually`).catch(() => {});
      }
      await this.egress?.close().catch(() => {});
      this.state.durationMs = (this.state.durationMs ?? 0) + (Date.now() - this.started);
      this.state.status = runStatus(this.state);
      await this.save();
      // The last snapshot carries the terminal disposition; it completes before the caller can release the run lease or remove the workspace.
      if (this.state.workspace && existsSync(this.state.workspace.dir)) {
        await this.persistCandidate().catch(async (error: unknown) => {
          await this.emit("candidate-checkpoint-error", error instanceof Error ? error.message.slice(0, 300) : "candidate snapshot failed").catch(() => {});
        });
      }
    }
    const reportPath = join(this.runDir, "report.md");
    await writeFile(reportPath, renderReport(this.state));
    // Numeric-only machine-readable export complements the existing human-readable usage report.
    await writeFile(join(this.runDir, "execution-metrics.json"), `${JSON.stringify(executionMetrics(this.state), null, 2)}\n`)
      .catch(async (error: unknown) => { await this.emit("metrics-export-error", `execution metrics export failed: ${error instanceof Error ? error.name : "unknown"}`).catch(() => {}); });
    await this.emit("report", reportPath);
    return { state: this.state, reportPath };
  }

  private egress?: EgressFilter;
  private childHome?: string;
  private sandbox?: SandboxCapability;

  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-11:26:
   * Every process that runs candidate or agent-chosen code (coder/reviewer shells, install, verify, reviewer reproductions, the differential driver, the frontend server) gets untrustedChildEnv: credentials blanked, a per-run scratch HOME, and proxy variables pointing at a local filter that refuses model-provider hosts.
   * Fails closed: a run whose filter cannot start does not run untrusted code.
   * This restricts; it is not a sandbox (see child-network.ts and docs/autonomous-run.md).
   */
  private async startIsolation(): Promise<void> {
    this.childHome = join(this.runDir, "child-home");
    await mkdir(this.childHome, { recursive: true });
    const env = process.env;
    const upstream = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || undefined;
    try {
      this.egress = await startEgressFilter({
        upstream, noProxy: env.NO_PROXY || env.no_proxy, deny: customProviderHosts(),
        onRefusal: (refusal) => void this.emit("egress-refused", `refused a command's request to ${refusal.host}: model providers are reachable only by the controller, inside the spending ceiling`),
      });
    } catch (error) {
      throw new RunFailure(`could not start the egress filter for untrusted commands: ${error instanceof Error ? error.message : String(error)}`, "failed", true);
    }
    // Verify the OS boundary before any planner/coder/reviewer session or repository command can start.
    this.sandbox = await commandSandbox();
    this.state.commandSandbox = {
      kind: this.sandbox.kind, ...(this.sandbox.reason ? { reason: this.sandbox.reason } : {}), allowUnsandboxed: false,
      ...(this.sandbox.limits ? { limits: { cgroup: `v${this.sandbox.limits.version}` as const, ...WORKER_LIMITS } } : {}),
    };
    if (this.sandbox.kind === "none") {
      throw new RunFailure(`refusing to start untrusted repository execution without a working OS sandbox: ${this.sandbox.reason ?? "unknown"}`, "failed", true);
    }
    /*
     * FNXC:AutonomousRunSandbox 2026-12-21-23:54:
     * Master mandate priority 4: every model-selected command runs with bounded CPU, memory and processes, failing closed.
     * A namespace sandbox without an operator cgroup delegation that passed its enforcement self-test is refused, with no opt-out: an unbounded fork or allocation inside the sandbox still exhausts the host.
     */
    if (!this.sandbox.limits) {
      throw new RunFailure(`refusing to start untrusted repository execution without enforced worker resource limits: no ${WORKER_CGROUP_NAME} cgroup delegation (memory, pids and cpu) passed its enforcement self-test; see docs/autonomous-run.md`, "failed", true);
    }
    // FNXC:AutonomousRunSandbox 2026-12-22-01:22: one aggregate run group per run, admitted host-wide (worker-limits.ts admitRun); per-command groups nest inside it.
    try {
      this.runGroup = await admitRun(this.sandbox.limits, { onWait: (live) => void this.emit("run-admission", `waiting for worker capacity: ${live} Fusion runs already hold it on this host (limit ${MAX_CONCURRENT_RUNS})`) });
    } catch (error) {
      throw new RunFailure(`refusing to start untrusted repository execution: ${error instanceof Error ? error.message : String(error)}`, "failed", true);
    }
    bindRunGroup(this.runGroup);
    this.state.commandSandbox.limits = { ...this.state.commandSandbox.limits!, run: RUN_LIMITS, maxConcurrentRuns: MAX_CONCURRENT_RUNS };
    if (this.options.sandboxRuntime !== false) {
      const prepared = await prepareNodeRuntime({ dir: join(this.runDir, "runtime") });
      this.runtime = prepared.runtime;
      await this.emit("sandbox-runtime", this.runtime
        ? `approved runtime in sandboxes: ${Object.entries(this.runtime.tools).map(([name, version]) => `${name} ${version}`).join(", ")}${prepared.problems.length ? `; unavailable: ${prepared.problems.join("; ")}` : ""}`
        : `no approved Node runtime: ${prepared.problems.join("; ")}; Node workloads will fail closed`);
    }
    const runtimeProblem = behaviorRuntimePreflight(this.options.sourceScope?.checks, this.runtime);
    if (runtimeProblem) {
      throw new RunFailure(`${runtimeProblem}; configure a qualified Node toolchain before launching model requests`, "failed", true);
    }
    await this.emit("command-sandbox", `untrusted commands require the verified ${this.sandbox.kind} OS sandbox; network access is disabled, only the active workspace is writable, and each command runs in its own cgroup ${this.sandbox.limits.version} group (${WORKER_LIMITS.memoryBytes / 1024 / 1024} MiB, ${WORKER_LIMITS.pids} processes, ${WORKER_LIMITS.cpuQuotaUs / WORKER_LIMITS.cpuPeriodUs} CPUs) inside this run's group (${RUN_LIMITS.memoryBytes / 1024 / 1024} MiB, ${RUN_LIMITS.pids} processes, ${RUN_LIMITS.cpuQuotaUs / RUN_LIMITS.cpuPeriodUs} CPUs in total; at most ${MAX_CONCURRENT_RUNS} runs per host)`);
  }

  /** Controller-approved immutable runtime descriptor, shared with browser and behavior observer. */
  private runtime?: SandboxRuntime;
  private exchangeRecorder?: ExchangeRecorder;
  /** Recordings of role models other than the planner's, keyed by model id (see openExchangeRecording). */
  private readonly extraRecorders = new Map<string, ExchangeRecorder>();

  /** Worker settings do not modify the controller environment. */
  private childEnv(): NodeJS.ProcessEnv {
    return { ...untrustedChildEnv({ filter: this.egress, home: this.childHome }), VIRTUAL_ENV: this.state.pythonEnv };
  }

  /** Execute model- or repository-selected shell commands in the verified OS sandbox. */
  private async runIsolatedShell(command: string, cwd: string, options: { timeoutMs: number; maxOutputChars?: number; env?: NodeJS.ProcessEnv; writable?: string[]; readOnly?: string[] }): Promise<CommandResult> {
    if (!this.sandbox || this.sandbox.kind === "none") throw new RunFailure("refusing untrusted command: no verified OS sandbox is available", "failed", true);
    const resolvedCwd = resolve(cwd);
    const parent = dirname(resolvedCwd);
    const hidden = [this.runDir, ...(resolvedCwd.startsWith("/tmp/") || resolvedCwd === "/tmp" ? [] : [parent])];
    return runSandboxed(this.sandbox, command, {
      cwd: resolvedCwd,
      writable: [resolvedCwd, ...(this.state.pythonEnv ? [this.state.pythonEnv] : []), ...(options.writable ?? [])],
      readOnly: options.readOnly, venv: this.state.pythonEnv,
      hide: hidden,
      ...(this.runtime ? { runtime: this.runtime } : {}),
    }, {
      timeoutMs: options.timeoutMs,
      maxOutputChars: options.maxOutputChars,
      env: sandboxEnv(options.env ?? this.childEnv(), "/tmp"),
    });
  }
  private provenance?: ProvenanceManifest;

  private get provenancePath(): string {
    return join(this.runDir, "provenance.json");
  }

  /**
   * FNXC:AutonomousRunProvenance 2026-12-21-06:19:
   * Each start or resume appends one attempt to `<runDir>/provenance.json`, before any model call, so every attempt is attributable to the exact engine build, checkout, dependencies, models, task and configuration that ran it.
   * A resolution problem (engine or @fusion/* packages from a different checkout than the invoking CLI, or a bundle built from a different commit than that checkout's HEAD) fails the run here, explicitly and before any paid inference; it is not recoverable by resuming.
   */
  private async recordProvenance(): Promise<void> {
    const o = this.options;
    const config = {
      baseCommit: o.baseCommit?.toLowerCase(),
      maxRepairIterations: o.maxRepairIterations, maxReviewRounds: o.maxReviewRounds, reviewMode: o.reviewMode ?? "probe", skipReview: o.skipReview === true,
      browserReview: o.browserReview !== false, repoMap: o.repoMap !== false, repoMapTokens: o.repoMapTokens, ...(o.taskGraph && o.taskGraph !== "off" ? { taskGraph: o.taskGraph } : {}), ...(o.taskExecution === "staged" ? { taskExecution: "staged" } : {}), ...(o.maxReplans ? { maxReplans: o.maxReplans } : {}), ...(o.inheritFromParent ? { inheritFromParent: true } : {}), ...(o.parallelTasks && o.parallelTasks > 1 ? { parallelTasks: o.parallelTasks } : {}), differential: o.differential !== false,
      differentialSpecSha256: o.differentialSpec === undefined ? undefined : sha256(canonicalJson(o.differentialSpec)), isolatePython: o.isolatePython !== false, maxDurationMs: o.maxDurationMs, push: o.push === true, pr: o.pr === true, draftPr: o.draftPr === true, ...(o.deliverUnverified ? { deliverUnverified: true } : {}),
      coderTurnTimeoutMs: o.coderTurnTimeoutMs, plannerTurnTimeoutMs: o.plannerTurnTimeoutMs, maxToolCallsPerTurn: o.maxToolCallsPerTurn, verifyTimeoutMs: o.verifyTimeoutMs,
      budget: o.budget ? { maxCostUsd: o.budget.maxCostUsd, maxOutputTokensPerCall: o.budget.maxOutputTokensPerCall, pricing: o.budget.pricing, ...(o.budget.additionalPricing ? { additionalPricing: o.budget.additionalPricing } : {}), ledgerCeilingUsd: o.budget.ledgerCeilingUsd } : undefined,
    };
    const manifest = await collectProvenance({
      runId: this.state.runId, parentRunId: o.parentRunId ?? this.state.provenance?.parentRunId, attempt: (await this.previousAttempts()).length + 1,
      task: this.state.task, repo: this.state.repo, baseBranch: o.baseBranch, baseCommit: o.baseCommit, invoker: o.invoker,
      models: this.state.models ?? {}, reasoning: this.state.reasoning, pricing: o.budget?.pricing, maxCostUsd: o.budget?.maxCostUsd,
      verifyCommand: o.verifyCommand ?? this.state.verifyCommand, installCommand: o.installCommand ?? this.state.installCommand, config,
      ...(o.engineBuildStamp !== undefined ? { stamp: o.engineBuildStamp } : {}),
    });
    if (this.state.workspace) manifest.target = { ...manifest.target, baseBranch: this.state.workspace.baseBranch, baseCommit: this.state.workspace.baseCommit, branch: this.state.workspace.branch, ...(this.state.commit ? { candidateCommit: this.state.commit } : {}) };
    this.provenance = manifest;
    this.state.provenance = {
      manifest: this.provenancePath, engineVersion: manifest.fusion.engine.version, engineRevision: engineRevision(manifest),
      taskSha256: manifest.task.sha256, configSha256: manifest.fingerprints.config, ...(manifest.parentRunId ? { parentRunId: manifest.parentRunId } : {}),
    };
    await this.writeProvenance();
    await this.emit("provenance", `engine ${manifest.fusion.engine.version ?? "unknown"} @ ${this.state.provenance.engineRevision.slice(0, 19)} from ${manifest.fusion.engine.sourceFile}; manifest ${this.provenancePath}`);
    // Recoverable: the fault is the Fusion installation, not the run; after relinking or rebuilding, `--resume` continues (an interrupted run keeps its progress and spend record).
    if (manifest.fusion.resolutionProblems.length) throw new RunFailure(`refusing to run: Fusion packages resolve from an unintended checkout or build: ${manifest.fusion.resolutionProblems.join("; ")}`, "failed", true);
  }

  /**
   * FNXC:AutonomousRunProvenance 2026-12-21-07:24:
   * Attempts recorded by earlier processes; a new attempt never replaces one (a decision resume adds no ResumeRecord, so attempt numbers come from this file).
   * An unreadable manifest is kept aside as provenance.json.corrupt-<time> rather than silently overwritten.
   */
  private async previousAttempts(): Promise<ProvenanceManifest[]> {
    if (!existsSync(this.provenancePath)) return [];
    try {
      const parsed = JSON.parse(await readFile(this.provenancePath, "utf8")) as { attempts?: ProvenanceManifest[] };
      return parsed.attempts ?? [];
    } catch {
      await rename(this.provenancePath, `${this.provenancePath}.corrupt-${Date.now()}`).catch(() => {});
      return [];
    }
  }

  private async updateProvenance(target: Partial<ProvenanceManifest["target"]>): Promise<void> {
    if (!this.provenance) return;
    this.provenance.target = { ...this.provenance.target, ...target };
    await this.writeProvenance();
  }

  private async writeProvenance(): Promise<void> {
    const manifest = this.provenance!;
    const attempts = (await this.previousAttempts()).filter((a) => a.attempt !== manifest.attempt);
    attempts.push(manifest);
    await writeFile(this.provenancePath, `${JSON.stringify({ schemaVersion: 1, runId: this.state.runId, attempts }, null, 2)}\n`);
  }

  /** Offer the coder a read-only checkout of the base commit; skipped for an empty remote, best-effort otherwise. */
  private async prepareBaseSnapshot(ws: Workspace): Promise<void> {
    if (ws.remoteWasEmpty || this.state.baseSnapshot) return;
    try {
      this.state.baseSnapshot = await snapshotBase(objectsDirOf(ws), ws.baseCommit, join(this.runDir, "base"));
      await this.emit("base-snapshot", `unmodified base checkout at ${this.state.baseSnapshot}`);
    } catch (error) {
      await this.emit("base-snapshot-unavailable", error instanceof Error ? error.message : String(error));
    }
  }

  private async isolateToolchain(ws: Workspace): Promise<void> {
    if (this.options.isolatePython === false || !isPythonProject(ws.dir)) return;
    const venvDir = join(this.runDir, "venv");
    const env = await createPythonEnv(venvDir);
    if (!env) {
      throw new RunFailure("refusing to continue with host Python: isolated virtual environment creation failed");
    }
    this.state.pythonEnv = env.venvDir;
    await this.emit("python-env", `isolated Python environment ${env.venvDir}`);
  }

  private async prepare(): Promise<Workspace> {
    if (this.done("preparing") && this.state.workspace && existsSync(this.state.workspace.dir)) return this.state.workspace;
    /*
    FNXC:AutonomousRunRecovery 2026-12-21-04:07:
    A completed preparation whose workspace is gone cannot be recovered: re-cloning would silently drop the work that later completed phases refer to.
    An unfinished preparation left only a partial clone, which is removed and redone.
    */
    if (this.done("preparing")) throw new RunFailure(`the run's workspace ${this.state.workspace?.dir ?? "(unknown)"} is missing; its completed phases cannot be recovered, so start a new run`);
    // A snapshot queued from an earlier checkpoint must not read the workspace while it is removed and cloned again.
    await this.candidateSnapshotWrite;
    await rm(join(this.runDir, "repo"), { recursive: true, force: true });
    await this.enter("preparing");
    const branch = this.options.branch ?? `fusion/${slugify(this.state.task).slice(0, 30)}-${this.state.runId.slice(-4)}`;
    const ws = await prepareWorkspace({ repo: this.state.repo, dir: join(this.runDir, "repo"), branch, baseBranch: this.options.baseBranch, baseCommit: this.options.baseCommit });
    if (this.options.baseCommit && ws.baseCommit !== this.options.baseCommit.toLowerCase()) throw new RunFailure(`repository resolved base ${ws.baseCommit}, not requested ${this.options.baseCommit}`, "failed", false);
    this.state.workspace = ws;
    await this.emit("workspace", `${ws.repo} -> ${ws.dir} (base ${ws.baseBranch}${ws.remoteWasEmpty ? ", remote was empty" : ""}, branch ${ws.branch})`);
    await this.complete("preparing");
    return ws;
  }

  /*
  FNXC:AutonomousRunRepoMap 2026-12-21-02:48:
  Built once, before planning, from the assignment text (mentioned files and identifiers personalize the ranking) and kept in state so the coder (and a resumed run) sees the same map.
  A map that cannot be built is recorded and the run continues without it.
  */
  private async buildRepoMap(ws: Workspace): Promise<string | undefined> {
    if (this.options.repoMap === false || this.options.repoMapTokens === 0) {
      this.state.repoMap = { disabledReason: this.options.repoMap === false ? "--no-repo-map" : "--repo-map-tokens 0" };
      return undefined;
    }
    try {
      const { files, truncated } = await listRepositoryFiles(ws.dir, 5000);
      if (!files.length) {
        this.state.repoMap = { disabledReason: "the repository has no files yet" };
        return undefined;
      }
      const map = await buildRepoMap(ws.dir, files, this.state.task, { maxTokens: this.options.repoMapTokens ?? 1024 });
      if (!map.map.trim()) {
        this.state.repoMap = { disabledReason: "nothing to map" };
        return undefined;
      }
      this.state.repoMap = { text: map.map, tokens: map.tokens, tagCount: map.tagCount, files: files.length, ...(truncated ? { truncated } : {}), seconds: map.seconds, topFiles: map.graphRankedFiles.slice(0, 10) };
      await writeFile(join(this.runDir, "repo-map.txt"), map.map);
      await this.emit("repo-map", `${map.tokens} tokens from ${map.tagCount} tags over ${files.length}${truncated ? "+ (first 5000 paths only)" : ""} files in ${map.seconds.toFixed(2)}s; top: ${map.graphRankedFiles.slice(0, 5).join(", ")}`);
      return map.map;
    } catch (error) {
      this.state.repoMap = { disabledReason: `could not build: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
      await this.emit("repo-map-error", this.state.repoMap.disabledReason);
      return undefined;
    }
  }

  private async plan(ws: Workspace, inspection: RepoInspection): Promise<void> {
    this.state.inspection = {
      fileCount: inspection.fileCount, isEmpty: inspection.isEmpty, languages: inspection.languages,
      detectedVerifyCommand: inspection.detectedVerifyCommand, detectedInstallCommand: inspection.detectedInstallCommand,
    };
    if (this.done("planning") && this.state.plan) {
      // Differential configuration is fixed at planning time; say so instead of silently ignoring new flags on resume.
      if (this.options.differentialSpec !== undefined || this.options.differential === false) await this.emit("differential-options-ignored", "differential flags only apply before planning; this resumed run keeps its original differential configuration");
      if (this.options.repoMap !== undefined || this.options.repoMapTokens !== undefined) await this.emit("repo-map-options-ignored", "repository map flags only apply before planning; this resumed run keeps the map it was planned with");
      if (this.options.browserReview === false && this.state.frontend && !this.state.frontend.disabledReason) await this.emit("browser-review-options-ignored", "--no-browser-review only applies before planning; this resumed run keeps browser review for its frontend criteria");
      this.refuseUnrunnableFrontend(this.state.frontend);
      return;
    }
    await this.enter("planning");
    /*
    FNXC:AutonomousRunPlanning 2026-12-23-03:56:
    The requirement inventory is built from the assignment before any planner request. An assignment that cannot be represented within the bounded review contract fails here explicitly, with no model call, instead of failing after paid planning turns.
    Plan diagnostics then combine the structural plan checks with deterministic traceability (missing, unknown and over-grouped identifiers), and the single correction names each one.
    */
    /*
    FNXC:AutonomousRunPlanning 2026-12-23-04:49:
    Claude-2 review R3: an assignment whose structure would make the inventory lose requirements (an unclosed code fence) is refused here, before any planner request, for every assignment and not only traced ones: an unclosed fence can collapse a multi-requirement assignment into one requirement, which would also switch traceability off.
    */
    const malformed = structureFailure(this.state.task);
    if (malformed) throw new RunFailure(malformed, "failed", false);
    /*
    FNXC:AutonomousRunPlanning 2026-12-23-05:54:
    Operator directive after M1 live run 51257291642: limits are derived from the reviewer's actual capacity, bookkeeping is the controller's, and corrections see every constraint at once.
    The inventory exempts the section that only restates the source scope's allowlist (checkSourceTree enforces it). The capacity refusal and the plan gate size the reviewer's verdict for the real criteria against half the run's per-call output cap (review-capacity.ts).
    A plan is accepted when it is structurally usable and its normalized obligations (normalizeObligations: unknown identifiers removed, repeated entries merged, uncited requirements added verbatim) fit that verdict; it is never refused for citation bookkeeping.
    Up to MAX_PLAN_CORRECTIONS corrections are requested, each with all current problems; a correction that returns exactly the same problems ends planning, since repeating the request would only spend.
    */
    const scope = this.options.sourceScope;
    const inventory = buildRequirementInventory(this.state.task, scope ? Object.keys(scope.changes) : []);
    const capacity = { operatorChecks: suppliedOperatorChecks(scope!).map(check => check.criterion), standardCriteria: STANDARD_CRITERIA, budgetTokens: reviewVerdictBudget(this.options.budget?.maxOutputTokensPerCall) };
    const overCapacity = capacityFailure(inventory, capacity);
    if (overCapacity) throw new RunFailure(overCapacity, "failed", false);
    const traced = isTraced(inventory);
    const operatorChecks = traced ? capacity.operatorChecks : [];
    const frontendGuide = this.options.browserReview !== false && !this.options.skipReview && this.options.reviewMode !== "static";
    const graphMode = this.options.taskGraph && this.options.taskGraph !== "off" ? this.options.taskGraph : undefined;
    const graphGuide = graphMode ? `\n${TASK_GRAPH_GUIDE}` : "";
    /*
    FNXC:AutonomousRunPlanning 2026-12-23-09:57:
    Task-graph problems (cycles, unknown or self dependencies, ownership conflicts between unordered tasks, deliverables missing from files, acceptance that only asserts tests run) join the existing plan gate, so they use the same bounded correction loop and the same "same problems twice ends planning" rule.
    */
    const gate = (plan: Plan, jsonPresent: boolean): string[] => [...planGate(plan, jsonPresent, STANDARD_CRITERIA.length, inventory, capacity), ...(graphMode ? planTaskGraphProblems(plan, graphMode) : [])];
    const planner = await this.agent("planner", plannerSystemPrompt(frontendGuide) + graphGuide, ws.dir);
    try {
      // Claude-3 R-06: operator IDs occupy the first positions even after F2
      // appends planner review obligations. Never map browser IDs by position
      // in the planner-authored acceptance list.
      const operatorForGuide = (this.options.sourceScope?.checks ?? []).map(check => check.criterion).filter((c): c is string => typeof c === "string");
      const inheritance = await this.inheritance(ws);
      const prompt = planningPrompt(this.state.task, inspection, await this.buildRepoMap(ws), inventory, operatorChecks) + (frontendGuide ? frontendCriteriaGuide(operatorForGuide) : "") + (inheritance?.mode === "context" ? `\n\n${parentContextSection(inheritance.parent)}` : "");
      // FNXC:AutonomousRunPlanning 2026-12-23-10:33: a reusable parent plan replaces only the first planner response; the plan gate, corrections, normalization and every later planning step run exactly as for a fresh plan.
      const result = inheritance?.mode === "reuse-plan" ? { text: inheritance.raw, error: undefined } : await this.turn(planner, prompt);
      if (result.error) throw new RunFailure(`planner failed: ${result.error}`, "failed", true);
      let proposed = parsePlan(result.text, this.state.task);
      let jsonPresent = Boolean(extractJson(result.text));
      let problems = gate(proposed, jsonPresent);
      /*
      FNXC:AutonomousRunPlanning 2026-12-23-18:31:
      Operator directive "Practical Autonomous Execution": a planner that cannot fit its review obligations into the reviewer's verdict budget must not end an otherwise usable run.
      When the plan is structurally usable and traced, and only the capacity gate refuses it, the controller replaces the planner's obligations with the compact set (every required requirement cited once, grouped by section).
      capacityFailure already proved that set fits, so no requirement is dropped and none is reviewed less strictly; only the planner's own extra judgements are discarded, and the event records that.
      Structural problems (no steps, no files, no JSON) are never guessed and still end planning after the bounded corrections.

      FNXC:AutonomousRunIntegration 2026-12-23-19:05:
      Task-graph problems (cycles, ownership conflicts, deliverables outside files) are structural too: compaction replaces only obligations, never the graph, so a plan with graph problems is not compactable.
      */
      const compactable = () => traced && planDiagnostics(proposed, jsonPresent, STANDARD_CRITERIA.length).length === 0
        && !(graphMode && planTaskGraphProblems(proposed, graphMode).length);
      for (let attempt = 1; problems.length; attempt++) {
        if (attempt > MAX_PLAN_CORRECTIONS && compactable()) break;
        if (attempt > MAX_PLAN_CORRECTIONS) throw new RunFailure(`planner did not provide a usable plan after ${MAX_PLAN_CORRECTIONS} corrections: ${problems.join("; ")}`, "failed", false);
        await this.emit("plan-correction", `planner response incomplete: ${problems.join("; ")}; requesting bounded correction ${attempt} of ${MAX_PLAN_CORRECTIONS}`, "planner");
        const frontendBeforeCorrection = proposed.frontend;
        const corrected = await this.turn(planner,
          planCorrectionPrompt(problems, this.state.task, frontendGuide ? frontendCriteriaGuide(operatorForGuide) : undefined, traced ? inventoryPlanningSection(inventory, operatorChecks) : "") + graphGuide);
        if (corrected.error) throw new RunFailure(`planner failed: ${corrected.error}`, "failed", true);
        proposed = parsePlan(corrected.text, this.state.task);
        // P-10: an earlier frontend declaration cannot silently disappear in
        // a structural correction; that would skip Claude-3's browser gate.
        // Refuse rather than invent or retarget its operator criterion ids.
        if (frontendBeforeCorrection && !proposed.frontend) {
          throw new RunFailure("corrected plan omitted the previously declared frontend; browser evidence must not be skipped", "failed", false);
        }
        const previous = problems;
        jsonPresent = Boolean(extractJson(corrected.text));
        problems = gate(proposed, jsonPresent);
        if (problems.length && problems.join("\n") === previous.join("\n") && compactable()) break;
        if (problems.length && problems.join("\n") === previous.join("\n")) throw new RunFailure(`planner did not provide a usable plan: correction ${attempt} returned the same problems: ${problems.join("; ")}`, "failed", false);
      }
      // FNXC:AutonomousRunBrowser 2026-12-23-19:55: a spec-only planner's frontend ids name these entries as it wrote them; setupFrontend maps them through compaction and normalization by text.
      const declaredObligations = proposed.acceptanceCriteria.slice(0, -STANDARD_CRITERIA.length);
      if (problems.length) {
        const compact = normalizeObligations(inventory, []).obligations;
        await this.emit("plan-compacted", `planner obligations still exceeded the reviewer's verdict budget after correction; the controller substituted ${compact.length} compact obligation(s) citing every required requirement once (planner-added judgements discarded)`, "planner");
        proposed = { ...proposed, acceptanceCriteria: [...compact, ...STANDARD_CRITERIA] };
      }
      const normalized = normalizeObligations(inventory, proposed.acceptanceCriteria.slice(0, -STANDARD_CRITERIA.length));
      if (normalized.notes.length) await this.emit("plan-normalized", normalized.notes.join("; "), "planner");
      proposed = { ...proposed, acceptanceCriteria: [...normalized.obligations, ...STANDARD_CRITERIA] };
      const tasks = graphMode ? parsePlanTasks(extractJson(proposed.raw)?.tasks).tasks : [];
      proposed = tasks.length ? { ...proposed, tasks } : proposed;
      this.state.plan = proposed;
      if (tasks.length) {
        const waves = executionWaves(tasks);
        await this.emit("plan-graph", `${tasks.length} tasks in ${waves.length} waves (critical path ${waves.length}, widest wave ${Math.max(...waves.map(w => w.length))}): ${waves.map(w => w.join("+")).join(" -> ")}`, "planner");
      }
      const operator = suppliedOperatorChecks(this.options.sourceScope!).map(check => check.criterion);
      const plannerObligations = this.state.plan.acceptanceCriteria.slice(0, -STANDARD_CRITERIA.length);
      if (!plannerObligations.length) throw new RunFailure("planner did not enumerate requirement review obligations", "failed", false);
      this.state.requirements = createRequirements(operator, plannerObligations, inventory, { specOnly: !operator.length });
      if (traced) this.state.plan.requirementInventory = inventory;
      // The operator's checks are fixed at the front, and the planner may only
      // ADD review obligations. They can never replace or relax operator checks.
      this.state.plan.acceptanceCriteria = [...operator, ...plannerObligations, ...STANDARD_CRITERIA];
      // Operator flags win, then the planner's choice, then deterministic detection.
      this.state.verifySource = this.options.verifyCommand !== undefined ? "operator"
        : this.state.plan.verifyCommand !== undefined ? "planner"
        : inspection.detectedVerifyCommand !== undefined ? "detected" : undefined;
      this.state.verifyCommand = this.options.verifyCommand ?? this.state.plan.verifyCommand ?? inspection.detectedVerifyCommand;
      await this.rejectTrivialVerifyCommand();
      this.state.installCommand = this.options.installCommand ?? this.state.plan.installCommand ?? inspection.detectedInstallCommand;
      await this.setupDifferential(ws, planner);
      const frontend = setupFrontend(this.state.plan, { browserReview: this.options.browserReview, reviewMode: this.options.reviewMode, skipReview: this.options.skipReview }, operator.length, { declared: declaredObligations, final: plannerObligations });
      if (frontend) {
        this.refuseUnrunnableFrontend(frontend);
        this.state.frontend = frontend;
        if (frontend.criteriaFallback) await this.emit("browser-criteria-fallback", frontend.criteriaFallback);
        await this.emit(frontend.disabledReason ? "browser-review-disabled" : "browser-review", frontend.disabledReason
          ? `frontend declared but browser review is off: ${frontend.disabledReason}`
          : `frontend at ${frontend.spec!.url} (start: ${frontend.spec!.start}); criteria ${frontend.criteria.join(", ")} need browser evidence in the sandboxed browser`);
      }
    } finally {
      await planner.dispose();
    }
    await writeFile(join(this.runDir, "plan.json"), `${JSON.stringify(this.state.plan, null, 2)}\n`);
    await this.emit("plan", `${this.state.plan.title} (${this.state.plan.steps.length} steps; verify: ${this.state.verifyCommand ?? "none yet"})`);
    await this.complete("planning");
  }

  /** The parent inheritance for this run's planning, recorded in state and the event log; undefined without --inherit-from-parent. */
  private async inheritance(ws: Workspace): Promise<Inheritance | undefined> {
    if (!this.options.inheritFromParent) return undefined;
    if (!this.options.parentRunId) throw new RunFailure("--inherit-from-parent needs --parent-run-id", "failed", false);
    let parent;
    try { parent = loadParent(resolveRunDir(this.options.parentRunId, this.options.runsRoot ?? defaultRunsRoot())); } catch (error) { throw new RunFailure(error instanceof Error ? error.message : String(error), "failed", false); }
    const decision = decideInheritance(parent, { task: this.state.operatorTask ?? this.state.task, scopeDigest: this.state.scopeDigest ?? "", baseCommit: ws.baseCommit });
    this.state.inherited = { parentRunId: parent.runId, mode: decision.mode, reasons: decision.reasons };
    await this.emit("inherit", decision.mode === "reuse-plan"
      ? `reusing the plan of parent run ${parent.runId} (same task, scope and base; its execution did not refute the plan); no planner turn unless the plan gate asks for a correction`
      : `planning with the context of parent run ${parent.runId}: ${decision.reasons.join("; ")}`, "planner");
    return decision;
  }

  /**
   * FNXC:AutonomousRunBrowser 2026-12-22-03:44:
   * A frontend that will be reviewed in the browser needs the verified OS sandbox, agent-browser's native executable and Chromium; without any of them the run fails closed at planning (and on resume) instead of reviewing on code reading or starting anything on the host.
   * `--no-browser-review` remains the explicit no-browser baseline.
   */
  private refuseUnrunnableFrontend(frontend: FrontendState | undefined): void {
    const refusal = frontendRefusal(frontend, () => (!this.sandbox || this.sandbox.kind === "none" ? `no verified OS sandbox${this.sandbox?.reason ? ` (${this.sandbox.reason})` : ""}` : browserToolingProblem(this.options.agentBrowser)));
    if (refusal) throw new RunFailure(refusal, "failed", true);
  }

  /*
  FNXC:AutonomousRunContext 2026-12-21-03:33:
  Adapted from OpenHands' LLMSummarizingCondenser `keep_first` (MIT; openhands/sdk/context/condenser/llm_summarizing_condenser.py): the opening events (task, plan) are never summarized away.
  Pi's compaction folds the coder's first prompt into a prose summary, so after the coder's context was compacted its next prompt re-states the assignment and the acceptance criteria verbatim; the reviewer judges against exactly those criteria.

  FNXC:AutonomousRunContext 2026-12-21-03:46:
  The baseline is the count when the current coder session started: a resumed run restores earlier compaction counts from state.json but starts a fresh, uncompacted session, which must not be told it was compacted.
  */
  private seenCoderCompactions = 0;
  /**
   * FNXC:AutonomousRunRecovery 2026-12-22-01:52:
   * A run resumed at a verify or review step starts a fresh coder session whose first prompt is a repair or revision instruction.
   * Without the recovery preamble that session never saw the assignment or the acceptance criteria; only a resumed code step used to carry them.
   */
  private coderNeedsRecovery = false;
  private coderFactory?: () => Promise<RoleAgent>;
  private countCompaction(role: AgentRole, succeeded: boolean): void {
    const key = succeeded ? "compactions" : "compactionFailures";
    const counts = (this.state[key] ??= {});
    counts[role] = (counts[role] ?? 0) + 1;
  }

  private anchored(prompt: string): string {
    const compactions = this.state.compactions?.coder ?? 0;
    if (compactions <= this.seenCoderCompactions || !this.state.plan) return prompt;
    this.seenCoderCompactions = compactions;
    return `${compactionAnchor(this.state.task, this.state.plan.acceptanceCriteria)}\n\n${prompt}`;
  }

  /*
  FNXC:AutonomousRunRecovery 2026-12-23-18:20:
  Operator direction (recover from malformed tool calls without human intervention): a coder turn that fails on a session-level fault (worker calls still malformed after MAX_INVALID_WORKER_BATCHES, or a response still truncated or incomplete after in-turn retries) no longer ends the run.
  The poisoned session is discarded and the same instruction is replayed in a fresh coder session with recoveryPrompt (the files on disk keep the work), at most MAX_CODER_SESSION_RECOVERIES times per run.
  Provider outages that outlast the in-turn retries, auth, policy, budget and deadline failures are not session faults and keep their existing outcomes (a recoverable interruption stays resumable with --resume).
  */
  private async coderTurn(prompt: string): Promise<void> {
    for (;;) {
      try {
        return await this.coderTurnOnce(prompt);
      } catch (error) {
        const sessionFault = isCoderSessionFault(error);
        const used = this.state.coderSessionRecoveries ?? 0;
        if (!sessionFault || used >= MAX_CODER_SESSION_RECOVERIES || !this.coderFactory) throw error;
        this.state.coderSessionRecoveries = used + 1;
        await this.save();
        await this.emit("coder-session-recovered", `${(error as Error).message.slice(0, 200)}; replaying the instruction in a fresh coder session (${used + 1}/${MAX_CODER_SESSION_RECOVERIES}); files on disk are kept`, "coder");
        await this.coder?.dispose().catch(() => {});
        this.coder = await this.coderFactory();
        this.coderNeedsRecovery = true;
      }
    }
  }

  private async coderTurnOnce(prompt: string): Promise<void> {
    const coder = this.coder!;
    if (this.coderNeedsRecovery && this.state.plan) prompt = recoveryPrompt(this.state.task, this.state.plan.acceptanceCriteria, prompt);
    this.coderNeedsRecovery = false;
    let result = await this.turn(coder, this.anchored(prompt));
    let status = parseStatus(result.text);
    // Premature termination guard: a turn that ends without the status line (or was cut off) gets bounded nudges to keep working.
    const nudgeUntilStatus = async () => {
      for (let nudge = 0; status.status === "missing" && nudge < 2; nudge++) {
        await this.emit("nudge", result.error ? `coder turn ended abnormally (${result.error}); asking it to continue` : "coder stopped without a status line; asking it to continue", "coder");
        result = await this.turn(coder, this.anchored(statusNudgePrompt()));
        status = parseStatus(result.text);
      }
    };
    await nudgeUntilStatus();
    if (status.status === "blocked") {
      // FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56: a BLOCKED conclusion is checked against the controller's own view of the workspace; while rejected commands remain unexecuted it is sent back once with that evidence, and a repeated BLOCKED stands.
      const workspace = await this.observeWorkspace();
      await this.emit("blocked-workspace-observed", `coder reported blocked (${status.reason}); ${workspace}${result.unexecuted?.length ? `; ${result.unexecuted.length} rejected command(s) never executed` : ""}`, "coder");
      if (result.unexecuted?.length && (this.state.blockedChallenges ?? 0) < 1) {
        this.state.blockedChallenges = (this.state.blockedChallenges ?? 0) + 1;
        await this.save();
        await this.emit("blocked-challenge", `asking the coder to resend ${result.unexecuted.length} rejected command(s) before accepting blocked`, "coder");
        result = await this.turn(coder, this.anchored(blockedVerificationPrompt(status.reason ?? "unspecified", result.unexecuted, workspace)));
        status = parseStatus(result.text);
        await nudgeUntilStatus();
      }
    }
    if (status.status === "blocked" && this.answeredFindings().length) {
      // FNXC:AutonomousRunDispute 2026-12-24-10:40: a BLOCKED answer to review findings may be a dispute; a valid one is recorded pending (cursor unchanged) and adjudicated by the review loop, never accepted as terminal on its own.
      const raised = await this.raiseDispute(result.text, status.reason ?? "unspecified", async (prompt) => {
        result = await this.turn(coder, this.anchored(prompt));
        status = parseStatus(result.text);
        await nudgeUntilStatus();
        return { text: result.text, status };
      });
      status = raised.status;
      if (raised.disputed) {
        this.state.coderStatus = status;
        this.conflictClaim = undefined;
        await this.save();
        return;
      }
    }
    this.state.coderStatus = status;
    this.conflictClaim = undefined;
    if (status.status === "conflict") await this.recordConflictClaim(result.text, status.reason);
    // P-05: cursor progression and completed status are one durable checkpoint.
    // An uncertain request still retains a replayable code instruction.
    const current = this.state.cursor;
    if (current?.step === "code") {
      this.state.cursor = { step: "verify", ...(current.repairs !== undefined ? { repairs: current.repairs } : {}), ...(current.attempts ? { attempts: current.attempts } : {}) };
    }
    await this.save();
    await this.emit("coder-turn-checkpointed", `completed coder turn; next step ${this.state.cursor?.step ?? "unknown"}`, "coder");
    if (status.status === "blocked") throw new RunFailure(`coder reported blocked: ${status.reason}`, "blocked");
  }

  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:36:
   * One coder turn of a parallel wave: its own coder session (same role, model, reasoning rung, spending guard, sandboxed worker and base snapshot) in the run's workspace, disposed after the turn.
   * It shares the status-line nudges and the BLOCKED stop with coderTurn but not coderTurn's single-session state (cursor progression, conflict claims, compaction anchor): the wave's cursor is set by the caller and one verification follows the whole wave.
   * A resumed wave task is wrapped in the recovery prompt, since the new session never saw the assignment.
   */
  private async concurrentCoderTurn(ws: Workspace, prompt: string, replay: boolean): Promise<void> {
    this.state.cursor = { step: "code", kind: "task", prompt };
    const agent = await this.agent("coder", CODER_SYSTEM_PROMPT, ws.dir, undefined, () => this.state.baseSnapshot ? [this.state.baseSnapshot] : []);
    try {
      let result = await this.turn(agent, replay && this.state.plan ? recoveryPrompt(this.state.task, this.state.plan.acceptanceCriteria, prompt) : prompt);
      let status = parseStatus(result.text);
      for (let nudge = 0; status.status === "missing" && nudge < 2; nudge++) {
        await this.emit("nudge", result.error ? `concurrent coder turn ended abnormally (${result.error}); asking it to continue` : "concurrent coder stopped without a status line; asking it to continue", "coder");
        result = await this.turn(agent, statusNudgePrompt());
        status = parseStatus(result.text);
      }
      if (status.status === "blocked") throw new RunFailure(`coder reported blocked: ${status.reason}`, "blocked");
    } catch (error) {
      if (isCoderSessionFault(error)) throw new ConcurrentSessionFault((error as Error).message);
      throw error;
    } finally {
      await agent.dispose();
      // FNXC:AutonomousRunPlanning 2026-12-23-10:52: the main coder session never saw this concurrent work; its next turn (typically the wave's repair) carries the assignment and criteria through the existing recovery wrapping.
      this.coderNeedsRecovery = true;
    }
  }

  /** Met criteria whose evidence cites no successful candidate probe this reviewer session actually executed, or whose cited probes the shared evidence rule rejects (see criterionProbeEvidenceProblem). */
  private unsupportedCriteria(reviewer: RoleAgent, verdict: ReviewVerdict): number[] {
    // FNXC:AutonomousRunReviewEvidence 2026-12-23-17:53: a cited probe must have exited 0 without timing out and be more than a listing; presence of a citation alone let a failed probe or `ls -la` approve (Claude-3, run 51314230674).
    /*
    FNXC:AutonomousRunReviewEvidence 2026-12-24-01:40:
    The cited-probe pool holds every successful candidate probe of the reviewed tree; whether a cited probe is strong enough for this criterion is decided by criterionProbeEvidenceProblem below (executed evidence for behavior and tests, relevant source inspection allowed for documentation and maintainability).
    Filtering the pool by isEvidenceProbe here rejected a maintainability judgement resting on `cat` of the changed sources before the category rule could accept it.
    */
    const probes = new Set((reviewer.executedCommands?.() ?? []).filter((p) => p.exitCode === 0 && !p.timedOut && p.workspace?.kind === "candidate" && p.workspace.tree === this.reviewedFingerprint).map((p) => p.id));
    const browserCriteria = new Set(this.state.frontend?.criteria ?? []);
    /*
    FNXC:AutonomousRunReviewEvidence 2026-12-24-00:09:
    Acceptance finding S1 (DealSpec#23 comment 8014014006): citing some recorded probe id is not enough in the live traced probe configuration.
    A met criterion is also unsupported when the shared evidence rule (criterionProbeEvidenceProblem) rejects its evidence: evidence-gap wording, or no cited probe that is a successful non-trivial candidate probe relevant to a category the criterion names.
    The rule applies to the probe-request retry as well, which never passes through completeReviewAssessments, so an irrelevant or trivial citation cannot approve on the retry either.
    */
    const executed = reviewer.executedCommands?.() ?? [];
    const criteriaText = this.state.plan?.acceptanceCriteria ?? [];
    return verdict.criteria.filter((c) => c.met && !(browserCriteria.has(c.id) && c.browser?.length && c.observed?.length)
      && (!resolveProbeCitations(c.evidence, executed).some((citation) => citation.probes.length > 0 && citation.probes.every((p) => probes.has(p.id))) || criterionProbeEvidenceProblem(criteriaText[c.id - 1] ?? "", c.evidence, executed, this.reviewedFingerprint ?? "", true) !== undefined)).map((c) => c.id);
  }

  /** Per-criterion decisions of the executed-evidence rule: met criteria in `unsupported` are unsupported (with the shared rule's reason), every other assessment stands. */
  private evidenceDecisions(reviewer: RoleAgent, verdict: ReviewVerdict, unsupported: readonly number[]): ReviewDecisionRecord[] {
    const executed = reviewer.executedCommands?.() ?? [];
    const criteriaText = this.state.plan?.acceptanceCriteria ?? [];
    return verdict.criteria.map((c) => {
      if (!unsupported.includes(c.id)) return this.decision(c.id, c.met, "supported", c.evidence);
      const reason = criterionProbeEvidenceProblem(criteriaText[c.id - 1] ?? "", c.evidence, executed, this.reviewedFingerprint ?? "", true) ?? "no cited probe is a successful, non-trivial probe of the reviewed candidate";
      return this.decision(c.id, c.met, "unsupported", c.evidence, reason);
    });
  }

  /**
   * FNXC:AutonomousRunReviewEvidence 2026-12-23-10:12:
   * Evidence-backed approval for traced probe reviews: a criterion judged met must cite a controller-recorded probe id. Missing citations go back to the same reviewer once (the coder cannot supply them).
   * A retry that marks a criterion unmet is honoured with its issues; a criterion still uncited becomes unmet, with an issue the coder can act on (make it demonstrable by a test through the real interface), so an unsupported approval turns into autonomous correction instead of delivery.
   */
  private async requireExecutedEvidence(reviewer: RoleAgent, verdict: ReviewVerdict): Promise<ReviewVerdict> {
    let missing = this.unsupportedCriteria(reviewer, verdict);
    await this.recordReviewDecisions("evidence-check", this.evidenceDecisions(reviewer, verdict, missing));
    if (!missing.length) return verdict;
    await this.emit("probe-evidence-requested", `criteria ${missing.join(", ")} judged met without citing an executed probe; asking the reviewer to exercise them`, "reviewer");
    const guard = this.reversalAfter(verdict);
    const retry = await this.turn(reviewer, `${probeEvidenceRequest(missing)}${reversalNote(guard)}`);
    let parsed: ReviewVerdict | undefined;
    try {
      parsed = /```json|\{/.test(retry.text) ? parseReview(retry.text, this.state.plan!.acceptanceCriteria ?? [], 0, this.reviewMustInspect, guard) : undefined;
      if (parsed?.malformed?.length) parsed = undefined;
    } catch {
      parsed = undefined;
    }
    const issues = [...verdict.issues];
    let criteria = verdict.criteria;
    if (parsed) {
      const supported = new Set(missing.filter((id) => !this.unsupportedCriteria(reviewer, parsed!).includes(id) && parsed!.criteria.find((c) => c.id === id)?.met));
      const refuted = missing.filter((id) => parsed!.criteria.find((c) => c.id === id)?.met === false);
      criteria = criteria.map((c) => {
        const answer = parsed!.criteria.find((r) => r.id === c.id);
        return answer && (supported.has(c.id) || refuted.includes(c.id)) ? { ...c, met: answer.met, evidence: answer.evidence } : c;
      });
      if (refuted.length) issues.push(...parsed.issues.filter((i) => !issues.includes(i)));
      const asked = missing;
      missing = missing.filter((id) => !supported.has(id) && !refuted.includes(id));
      const retried = parsed;
      const askedDecision = (id: number): ReviewDecisionRecord => {
        const answer = retried.criteria.find((c) => c.id === id);
        if (refuted.includes(id)) return this.decision(id, false, "supported", answer?.evidence);
        if (supported.has(id)) return this.decision(id, true, "supported", answer?.evidence);
        return this.evidenceDecisions(reviewer, retried, [id]).find((d) => d.criterion === id) ?? this.decision(id, true, "unsupported", criteria.find((c) => c.id === id)?.evidence, "the evidence retry did not assess the criterion");
      };
      await this.recordReviewDecisions("evidence-retry", criteria.map((c) => (asked.includes(c.id) ? { ...askedDecision(c.id), asked: true } : this.decision(c.id, c.met, "supported", c.evidence))));
      if (refuted.length) await this.emit("probe-evidence-refuted", `probing showed criteria ${refuted.join(", ")} unmet`, "reviewer");
    }
    if (!parsed && missing.length) await this.recordReviewDecisions("evidence-retry", criteria.map((c) => (missing.includes(c.id) ? { ...this.decision(c.id, c.met, "unsupported", c.evidence, "the evidence retry returned no usable verdict"), asked: true } : this.decision(c.id, c.met, "supported", c.evidence))));
    if (missing.length) {
      await this.emit("probe-evidence-missing", `criteria ${missing.join(", ")} still cite no executed probe; treated as unmet`, "reviewer");
      criteria = criteria.map((c) => (missing.includes(c.id) ? { ...c, met: false, evidence: `${c.evidence} [controller: no executed probe cited]` } : c));
      issues.push(`Criteria ${missing.join(", ")} could not be demonstrated by any executed probe. Make each demonstrable with tests that exercise it through the real interface, including its negative and boundary cases, and run them.`);
    }
    const unmet = criteria.some((c) => !c.met);
    return { ...verdict, criteria, issues, ...(unmet && verdict.verdict === "approve" ? { verdict: "revise" as const, ...clearUnsubstantiated(verdict) } : {}) };
  }

  /** The controller's own summary of the workspace: which files differ from the base commit (never model-reported). */
  private async observeWorkspace(): Promise<string> {
    const ws = this.state.workspace;
    if (!ws || !existsSync(ws.dir)) return "the workspace could not be inspected";
    try {
      const files = await changedFiles(ws);
      if (!files.length) return "no file differs from the base commit";
      return `${files.length} file(s) differ from the base commit: ${files.slice(0, 20).join(", ")}${files.length > 20 ? `, +${files.length - 20} more` : ""}`;
    } catch {
      return "the workspace could not be inspected";
    }
  }

  /** Claim from the latest coder turn, awaiting independent assessment at the next review; cleared by any later coder turn that does not repeat it. */
  private conflictClaim?: TradeoffClaim;

  /*
  FNXC:AutonomousRunTradeoff 2026-12-21-01:26:
  A coder CONFLICT status counts only with a well-formed claim (>= 2 conflicting criteria, >= 2 alternatives) and only until the reviewer has refuted MAX_CONFLICT_CLAIMS claims; otherwise it is treated as DONE and the ordinary verification and review gates decide, so a claim can never be used to skip work.
  The claim lives in memory until the next review; a crash in between loses it (the coder can claim again after resume).
  */
  /** FNXC:AutonomousRunDispute 2026-12-24-10:40: the task specification disputes and rulings must quote: the operator's task and the plan's acceptance criteria. */
  private specification(): string[] {
    return [this.state.task, ...(this.state.plan?.acceptanceCriteria ?? [])];
  }

  /**
   * FNXC:AutonomousRunReviewFindings 2026-12-25-02:02:
   * L3 (DealSpec#23 8052296740): reproducibility and normative correctness are recorded apart. A blocking reproducible finding whose "basis" is verbatim task or criterion text (the dispute rule's quotesSpecification) is "quoted"; any other is "unestablished".
   * Neither changes routing or D2-R: confirmed findings still reach the coder and still bind until corrected or dismissed. The label tells the coder and the adjudicator that an unquoted expectation is a reading, so material ambiguity is resolved by the existing single binding adjudication rather than coded on the reviewer's word.
   */
  private withNormativeBasis(findings: ReviewFinding[]): ReviewFinding[] {
    const specification = this.specification();
    return findings.map((f) => (isBlocking(f) && f.kind === "reproducible" ? { ...f, normative: f.basis && quotesSpecification(f.basis, specification) ? "quoted" : "unestablished" } : f));
  }

  /** Blocking, non-refuted findings of the latest review when the current coder turn answers them (a revision or redesign); otherwise none. */
  private answeredFindings(): ReviewFinding[] {
    const cursor = this.state.cursor;
    if (cursor?.step !== "code" || (cursor.kind !== "revision" && cursor.kind !== "redesign")) return [];
    // A redesign replays every round of the session, so its findings are disputable too; latest round first, so a reviewer label resolves to the newest finding.
    const rounds = cursor.kind === "redesign" ? this.state.reviews.slice(this.state.reviewBase ?? 0).reverse() : this.state.reviews.slice(-1);
    return rounds.flatMap((r) => r.findings ?? []).filter((f) => f.severity !== "minor" && f.validation?.status !== "not_reproduced");
  }

  private pendingDispute(): DisputeRecord | undefined {
    return this.state.disputes?.find((d) => d.status === "pending");
  }

  /**
   * FNXC:AutonomousRunDispute 2026-12-24-10:40:
   * A BLOCKED answer to review findings: a valid structured dispute is recorded pending (durably, before adjudication); otherwise the coder is asked once for a structured dispute, a fix, or a restated external blocker.
   * Findings already settled are never disputed again and never trigger the challenge: an upheld finding must be corrected, so BLOCKED on it stays terminal.
   * MAX_DISPUTES bounds disputes per run; past it a BLOCKED is terminal as before.
   */
  private async raiseDispute(text: string, reason: string, ask: (prompt: string) => Promise<{ text: string; status: ReturnType<typeof parseStatus> }>): Promise<{ disputed: boolean; status: ReturnType<typeof parseStatus> }> {
    const findings = this.answeredFindings();
    const disputes = this.state.disputes ?? [];
    const blocked = (why: string) => ({ disputed: false, status: { status: "blocked" as const, reason: `${reason}; ${why}` } });
    const open = findings.filter((f) => !settledRuling(disputes, f));
    if (!open.length) {
      const settled = findings.map((f) => settledRuling(disputes, f)!);
      return blocked(`finding(s) ${findings.map((f) => f.id).join(", ")} were settled by binding adjudication ${[...new Set(settled.map((s) => s.dispute.id))].join(", ")} (${[...new Set(settled.map((s) => s.ruling.decision))].join(", ")}); they cannot be disputed again`);
    }
    const spec = this.specification();
    let claim = parseDisputeClaim(text);
    let check = claim && checkClaim(claim, findings, spec, disputes);
    if (!check?.ok && !(check && "settled" in check && check.settled) && (this.state.disputeChallenges ?? 0) < 1) {
      this.state.disputeChallenges = (this.state.disputeChallenges ?? 0) + 1;
      await this.save();
      await this.emit("dispute-challenge", `coder reported blocked while answering findings ${open.map((f) => f.id).join(", ")}${check && !check.ok ? ` (${check.reason})` : ""}; asking once for a structured dispute, a fix, or the external blocker`, "coder");
      const answer = await ask(disputeChallengePrompt(reason, open, check && !check.ok ? check.reason : undefined));
      if (answer.status.status !== "blocked") return { disputed: false, status: answer.status };
      reason = answer.status.reason ?? reason;
      claim = parseDisputeClaim(answer.text);
      check = claim && checkClaim(claim, findings, spec, disputes);
    }
    if (!claim || !check) return blocked("no structured dispute of the review findings was given");
    if (!check.ok) return blocked(`the dispute was not accepted: ${check.reason}`);
    /*
     * FNXC:AutonomousRunDispute 2026-12-24-20:23:
     * Round 6 audit: a valid objection to findings no adjudication has settled, raised after the run spent its MAX_DISPUTES, used to end the run BLOCKED (terminal, as if the coder had hit an external blocker).
     * It is an unresolved dispute: the operator decides and nothing is delivered (review_escalated). The budget still bounds adjudications per run; only the outcome is corrected.
     * An invalid or absent claim, and a dispute of an already settled finding, stay BLOCKED as before.
     */
    if (coderDisputes(disputes).length >= MAX_DISPUTES) {
      throw new RunFailure(`${reason}; the coder raised a valid objection to ${check.findings.map((f) => f.id).join(", ")}, but the run already used its ${MAX_DISPUTES} disputes, so the objection is unresolved and escalated to the operator; nothing is delivered`, "review_escalated");
    }
    const record: DisputeRecord = {
      id: `D${disputes.length + 1}`, round: this.state.reviews.at(-1)!.round, findings: check.findings.map(freezeFinding),
      objection: claim.objection.slice(0, 2000), specQuote: claim.specQuote.slice(0, 500), evidence: claim.evidence.map((e) => e.slice(0, 500)), status: "pending", at: new Date().toISOString(),
    };
    (this.state.disputes ??= []).push(record);
    await this.save();
    await this.emit("dispute-raised", `${record.id}: coder disputes ${record.findings.map((f) => f.id).join(", ")} citing "${record.specQuote.slice(0, 120)}"; routing to an independent adjudicator`, "coder");
    return { disputed: true, status: { status: "blocked", reason: `disputed ${record.findings.map((f) => f.id).join(", ")} (${record.id})` } };
  }

  /**
   * FNXC:AutonomousRunDispute 2026-12-24-10:40:
   * The single binding adjudication: a fresh reviewer session (not the one that raised the finding, no tools) rules once per pending dispute.
   * A provider failure leaves the record pending, so retries and restarts adjudicate the same dispute exactly once; a settled ruling is final.
   * Upheld: a correction turn for the upheld findings. Dismissed only: the findings are retired and verification and the ordinary review resume (a dismissal never approves). Any unresolved: review_escalated, no delivery.
   */
  /** The coder instruction for a review's revision or redesign (also rebuilt after a specification check, without its dismissed findings). */
  private resumeCursor(ws: Workspace, resume: SpecCheckResume, removed: readonly string[] = [], note = ""): NonNullable<RunState["cursor"]> {
    const keep = (issues: readonly string[]) => issues.filter((issue) => !removed.some((id) => issue.startsWith(`[${id} `)));
    if (resume.kind === "redesign") {
      const rounds = (resume.rounds ?? []).map((r) => ({ ...r, issues: keep(r.issues) }));
      return { step: "code", kind: "redesign", prompt: `${resume.lead}${note}${redesignPrompt(rounds, ws.baseCommit, this.state.baseSnapshot)}\n\n${DISPUTE_GUIDE}` };
    }
    return { step: "code", kind: "revision", prompt: `${resume.lead}${note}${revisionPrompt(keep(resume.issues ?? []), resume.summary ?? "", this.state.baseSnapshot)}\n\n${DISPUTE_GUIDE}` };
  }

  /*
  FNXC:AutonomousRunSpecCheck 2026-12-25-20:37:
  LV10-1 (disputes.ts SPEC_CHECK_OBJECTION): before the coder acts on a review, every blocking finding of that review that the controller confirmed but whose expectation quotes no task text, and that no adjudication has settled, goes to the single binding adjudication as one controller-opened check.
  No extra reviewer turn and no new layer: one adjudicator call per review round that has such findings, at most once per finding (a settled finding is never checked again), within the existing round limits.
  */
  private async openSpecCheck(resume: SpecCheckResume): Promise<void> {
    const review = this.state.reviews.at(-1);
    const disputes = this.state.disputes ?? [];
    const unchecked = (review?.findings ?? []).filter((f) => isBlocking(f) && f.kind === "reproducible" && f.validation?.status === "confirmed" && f.normative === "unestablished" && !settledRuling(disputes, f));
    if (!review || !unchecked.length) return;
    const record: DisputeRecord = {
      id: `D${disputes.length + 1}`, round: review.round, findings: unchecked.map(freezeFinding), objection: SPEC_CHECK_OBJECTION, specQuote: "", evidence: [],
      status: "pending", at: new Date().toISOString(), origin: "controller", resume,
    };
    (this.state.disputes ??= []).push(record);
    await this.save();
    await this.emit("spec-check-requested", `${record.id}: finding(s) ${unchecked.map((f) => f.id).join(", ")} reproduce, but their expectation quotes no task requirement; checking them against the specification before any coder turn`, "reviewer");
  }

  private async adjudicateDispute(ws: Workspace): Promise<"continue" | "escalated"> {
    const dispute = this.pendingDispute()!;
    await this.emit("dispute-adjudication", `${dispute.id}: independent adjudication of ${dispute.findings.map((f) => f.id).join(", ")}`, "reviewer");
    const adjudicator = await this.agent("reviewer", ADJUDICATOR_SYSTEM_PROMPT, ws.dir);
    let text: string;
    try {
      // turn() throws on any provider error, leaving the dispute pending for the retry or restart.
      text = (await this.turn(adjudicator, adjudicationRequest(this.state.task, this.state.plan?.acceptanceCriteria ?? [], dispute, this.state.disputes ?? []))).text;
    } finally {
      await adjudicator.dispose().catch(() => {});
    }
    dispute.rulings = parseRulings(text, dispute, this.specification());
    dispute.status = "settled";
    dispute.settledAt = new Date().toISOString();
    const summary = dispute.rulings.map((r) => `${r.findingId} ${r.decision}`).join(", ");
    if (dispute.rulings.some((r) => r.decision === "unresolved")) {
      this.state.outcome = "review_escalated";
      this.state.cursor = undefined;
      if (!this.done("coding")) await this.complete("coding");
      await this.save();
      await this.emit("review-escalated", isSpecCheck(dispute)
        ? `${dispute.id} specification check unresolved (${summary}); the finding(s) are withheld from the coder and an operator must decide; the candidate is not approved`
        : `${dispute.id} unresolved (${summary}); an operator must decide; the candidate is not approved`, "reviewer");
      return "escalated";
    }
    if (isSpecCheck(dispute) && dispute.resume) {
      const dismissed = dispute.rulings.filter((r) => r.decision === "dismiss").map((r) => r.findingId);
      const upheld = dispute.rulings.filter((r) => r.decision === "uphold");
      const note = upheld.length ? `The controller checked ${upheld.map((r) => r.findingId).join(", ")} against the specification; an independent adjudicator upheld ${upheld.length === 1 ? "it" : "them"}: ${upheld.map((r) => `${r.findingId} rests on "${r.basis}"`).join("; ")}. Correct ${upheld.length === 1 ? "it" : "them"} without breaking any other stated requirement.\n\n` : "";
      const cursor = this.resumeCursor(ws, dispute.resume, dismissed, note);
      const remaining = dispute.resume.kind === "redesign" ? (dispute.resume.rounds ?? []).some((r) => r.issues.some((i) => !dismissed.some((id) => i.startsWith(`[${id} `)))) : (dispute.resume.issues ?? []).some((i) => !dismissed.some((id) => i.startsWith(`[${id} `)));
      this.state.cursor = remaining ? cursor : { step: "verify" };
      await this.save();
      await this.emit("spec-check-settled", `${dispute.id}: ${summary}; ${remaining ? `the coder gets the review's remaining issues${dismissed.length ? ` without dismissed ${dismissed.join(", ")}` : ""}` : "every issue was dismissed; verification and a fresh review resume without a coder turn"}`, "reviewer");
      return "continue";
    }
    this.state.cursor = dispute.rulings.some((r) => r.decision === "uphold")
      ? { step: "code", kind: "revision", prompt: upheldCorrectionPrompt(dispute) }
      : { step: "verify" };
    await this.save();
    await this.emit("dispute-settled", `${dispute.id}: ${summary}; ${this.state.cursor.step === "code" ? "the coder must correct the upheld finding(s)" : "dismissed finding(s) retired; verification and review resume"}`, "reviewer");
    return "continue";
  }

  private async recordConflictClaim(text: string, reason?: string): Promise<void> {
    const json = extractJson(text);
    const claim = parseTradeoffClaim(json?.conflict ?? json, this.state.plan?.acceptanceCriteria.length ?? 0);
    if (!claim) {
      await this.emit("conflict-claim-invalid", `coder reported a conflict (${reason ?? "unspecified"}) without a well-formed claim (needs >= 2 criteria and >= 2 alternatives); treating it as done`, "coder");
      return;
    }
    if ((this.state.conflictClaims ?? 0) >= MAX_CONFLICT_CLAIMS) {
      await this.emit("conflict-claims-exhausted", `the reviewer already refuted ${MAX_CONFLICT_CLAIMS} conflict claims; treating this one as done`, "coder");
      return;
    }
    this.conflictClaim = claim;
    await this.emit("conflict-claimed", `criteria ${claim.conflictingCriteria.join(" vs ")}: ${claim.description.slice(0, 300)}`, "coder");
  }

  /*
  FNXC:AutonomousRunTradeoff 2026-12-21-01:26:
  A confirmed conflict stops the run as tradeoff_required: the candidate is committed on the local run branch (never pushed) and saved as a patch, and the operator gets tradeoff.md/json with the conflicting criteria, evidence, the latest differential, the alternatives and the recommendation.
  */
  private async raiseTradeoff(ws: Workspace, claim: TradeoffClaim, raisedBy: "coder" | "reviewer", confirmation?: string): Promise<never> {
    const sequence = (this.state.tradeoffs?.length ?? 0) + 1;
    const id = interruptId(this.state.runId, sequence);
    const criteria = this.state.plan?.acceptanceCriteria ?? [];
    const candidatePatch = join(this.runDir, `tradeoff-${id}.patch`);
    await writeFile(candidatePatch, await diffAgainstBase(ws));
    const lastDifferential = this.state.differentials?.at(-1);
    const report: TradeoffReport = {
      ...claim, id, raisedBy, confirmation, candidatePatch,
      criteriaText: Object.fromEntries(claim.conflictingCriteria.map((n) => [n, criteria[n - 1] ?? "(unknown)"])),
      differential: lastDifferential && !lastDifferential.passed ? lastDifferential.text : undefined,
    };
    // Pinned by a local ref so it survives the final commit replacing it on the branch.
    report.candidateCommit = await commitWorkTreeSnapshot(ws, `Candidate pending operator decision ${id} (not approved; not pushed)\n\nAutonomous Fusion run ${this.state.runId}.\n`, `refs/fusion/candidates/${id}`);
    this.state.tradeoffs = [...(this.state.tradeoffs ?? []), report];
    this.state.interrupt = { id, kind: "tradeoff", payload: report, responseSchema: decisionSchema(report), createdAt: new Date().toISOString() };
    const delivery = this.options.pr ? ` --pr${this.options.draftPr ? " --draft" : ""}` : this.options.push ? " --push" : "";
    const permittedHint = this.state.differential?.spec && report.alternatives.find((a) => a.id === report.recommendation.alternative)?.violates.includes(this.differentialCriterion())
      ? { permitted: [{ id: "accepted-change", reason: "why this behavior change is accepted", when: "<python expression over the inputs, base and cand>" }] }
      : {};
    const resumeHint = `fn run --resume ${this.runDir}${delivery} --decision '${JSON.stringify({ interruptId: id, choice: report.recommendation.alternative, note: "optional guidance", ...permittedHint })}'`;
    await writeFile(join(this.runDir, "tradeoff.json"), `${JSON.stringify(this.state.interrupt, null, 2)}\n`);
    await writeFile(join(this.runDir, "tradeoff.md"), renderTradeoff(report, resumeHint));
    await this.emit("tradeoff-required", `${id}: criteria ${claim.conflictingCriteria.join(" vs ")} (raised by ${raisedBy}${confirmation ? ", confirmed by the reviewer" : ""}); recommended ${report.recommendation.alternative}`);
    throw new RunFailure(`requirement conflict ${id} needs an operator decision; see ${join(this.runDir, "tradeoff.md")}`, "tradeoff_required");
  }

  private installedManifestKey?: string;

  private async maybeInstall(ws: Workspace): Promise<void> {
    if (!this.state.installCommand) return;
    // Hashed in-process: `git hash-object` in the workspace would apply its (model-writable) clean filters in the controller.
    const hash = createHash("sha256");
    for (const f of ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "requirements.txt", "pyproject.toml"]) {
      const path = join(ws.dir, f);
      // FNXC:AutonomousRunSandbox 2026-12-21-22:04: Never follow a worker-created link or block on a FIFO in the controller.
      const entry = lstatSync(path, { throwIfNoEntry: false });
      if (entry && (!entry.isFile() || entry.size > 16 * 1024 * 1024)) throw new RunFailure("unsafe installation manifest " + f);
      hash.update(`${f}\0${entry ? createHash("sha256").update(await readFile(path)).digest("hex") : "-"}\0`);
    }
    const key = hash.digest("hex");
    if (key === this.installedManifestKey) return;
    await this.emit("install", this.state.installCommand);
    const result = await this.runIsolatedShell(this.state.installCommand, ws.dir, { timeoutMs: 15 * 60_000 });
    if (result.exitCode !== 0 || result.timedOut) {
      await this.emit("install-failed", tailText(result.output, 2000));
      throw new RunFailure("worker installation failed", "failed", true);
    }
    this.installedManifestKey = key;
  }

  /**
   * FNXC:AutonomousRunProbes 2026-12-21-11:14:
   * A planner-proposed or detected verify command that only sets an exit status (`true`, `exit 0`, `echo ok`) would pass any candidate; it is dropped and the run proceeds as if none existed (the reviewer judges tests itself, and is told so).
   * An operator's --verify is trusted as given.
   */
  private async rejectTrivialVerifyCommand(): Promise<void> {
    const command = this.state.verifyCommand;
    if (!command || this.options.verifyCommand !== undefined || !isTrivialCommand(command)) return;
    this.state.verifyCommand = undefined;
    await this.emit("verify-rejected", `\`${command}\` only sets an exit status and cannot verify anything; continuing without automated verification`);
  }

  /** Run the verify command in `cwd` with the untrusted child environment; a run that collected no tests is a failure. */
  private async runVerifyCommand(cwd: string, iteration: number): Promise<{ record: VerificationRecord; result: CommandResult }> {
    const command = this.state.verifyCommand!;
    // Fresh bytecode cache per run: a .pyc the coder wrote in the same second as a same-size edit would otherwise mask the edit (observed in the offline e2e).
    const result: CommandResult = await this.runIsolatedShell(command, cwd, {
      timeoutMs: this.clampToDeadline(this.options.verifyTimeoutMs ?? 10 * 60_000), maxOutputChars: 12_000,
    });
    // FNXC:AutonomousRunProbes 2026-12-21-11:14: a run that collected no tests demonstrates nothing, so it is a failed verification the coder must fix (tests are required by the standard criteria).
    const evidence = classifyVerification(command, result.output, result.exitCode, result.timedOut, operatorVerifierAuthorized(this.state.verifySource, this.options.verifyCommand !== undefined));
    const noTests = result.exitCode === 0 && !result.timedOut && ranNoTests(result.output);
    const record: VerificationRecord = {
      iteration, command, exitCode: result.exitCode, timedOut: result.timedOut,
      passed: evidence.passed, durationMs: result.durationMs,
      outputTail: `${tailText(result.output, 6000)}${evidence.reason ? "\n[fn run] " + evidence.reason : ""}`,
      evidenceKind: evidence.kind, testCountProven: evidence.testCountProven,
      ...(evidence.reason ? { evidenceNote: evidence.reason } : {}),
      ...(noTests ? { noTests: true } : {}),
    };
    return { record, result };
  }

  /*
  FNXC:AutonomousRunVerification 2026-12-23-23:28:
  Supplemental assignment (acceptance-lane finding, DealSpec#23): a planner-selected verifier that exits 0 without recognizable evidence was fed back to the coder as a failed verification, and the coder, which cannot change the verify command, repaired until the run stalled with no word that the verifier itself was inadequate.
  The fail-closed standard is unchanged: such a result never passes (classifyVerification), and an operator's --verify command is never replaced.
  Instead the run says which verifier is inadequate and why, then replaces it (the repository's detected verify command first, else one planner correction turn) and re-verifies the same tree without spending a repair.
  At most MAX_VERIFIER_REPLACEMENTS replacements per run; beyond that the run fails, not resumable, naming every rejected verifier and telling the operator to pass --verify.
  */
  private inadequateVerifier(record: VerificationRecord): boolean {
    return record.evidenceKind === "unsubstantiated" && record.exitCode === 0 && !record.timedOut
      && this.options.verifyCommand === undefined && this.state.verifySource !== "operator";
  }

  private async replaceInadequateVerifier(ws: Workspace, record: VerificationRecord): Promise<void> {
    record.inadequateVerifier = true;
    const rejected = [...new Set([...(this.state.rejectedVerifiers ?? []), record.command])];
    this.state.rejectedVerifiers = rejected;
    const used = this.state.verifierReplacements ?? 0;
    const exhausted = used >= MAX_VERIFIER_REPLACEMENTS;
    await this.emit("verify-inadequate", `\`${record.command}\` exited 0 without recognizable test-runner or static-analysis evidence; a successful exit alone does not establish correctness, so this verifier cannot accept the change${exhausted ? "" : `; selecting a replacement verifier (${used + 1}/${MAX_VERIFIER_REPLACEMENTS})`}`);
    const refuse = (why: string) => new RunFailure(`no adequate verifier: ${why}. Rejected (exited 0 without recognizable test or static-analysis evidence): ${rejected.map(c => `\`${c}\``).join(", ")}. Start a new run with --verify naming a test runner that reports executed tests, or an operator-authorized check`, "failed", false);
    if (exhausted) throw refuse(`${MAX_VERIFIER_REPLACEMENTS} replacement verifiers were also inadequate`);
    // Persisted before any model turn, so an interruption during selection still spends this attempt.
    this.state.verifierReplacements = used + 1;
    await this.save();
    const usable = (command: unknown): command is string => typeof command === "string" && command.trim().length > 0 && command.length <= 2000
      && !command.includes("\0") && !isTrivialCommand(command) && !rejected.includes(command.trim());
    const inspection = await inspectRepository(ws.dir);
    const detected = inspection.detectedVerifyCommand ?? detectCommands(inspection.files, inspection.manifests).verify;
    let replacement: string | undefined;
    let source: "detected" | "planner" = "detected";
    if (usable(detected)) replacement = detected.trim();
    else {
      source = "planner";
      const planner = await this.agent("planner", plannerSystemPrompt(false), ws.dir);
      try {
        const turn = await this.turn(planner, verifierCorrectionPrompt(this.state.task, rejected, record.evidenceNote));
        if (turn.error) throw new RunFailure(`planner failed while replacing an inadequate verifier: ${turn.error}`, "failed", true);
        const proposed = extractJson(turn.text)?.verifyCommand;
        if (usable(proposed)) replacement = proposed.trim();
      } finally {
        await planner.dispose();
      }
    }
    if (!replacement) throw refuse(source === "planner" ? "the planner did not name a usable replacement verifier" : "no replacement verifier was found");
    this.state.verifyCommand = replacement;
    this.state.verifySource = source;
    await this.emit("verify-replaced", `verifying with \`${replacement}\` (${source === "detected" ? "detected in the repository" : "planner correction"}); the replacement is held to the same evidence standard`);
    await this.save();
  }

  private async verifyOnce(ws: Workspace, iteration: number): Promise<VerificationRecord | undefined> {
    if (!this.state.verifyCommand) {
      // The coder may have created tests; try detection again before giving up on automated verification.
      const inspection = await inspectRepository(ws.dir);
      this.state.verifyCommand = inspection.detectedVerifyCommand ?? detectCommands(inspection.files, inspection.manifests).verify;
      this.state.installCommand ??= inspection.detectedInstallCommand;
      await this.rejectTrivialVerifyCommand();
      if (!this.state.verifyCommand) return undefined;
      this.state.verifySource ??= "detected";
      await this.emit("verify-detected", this.state.verifyCommand);
    }
    await this.maybeInstall(ws);
    const { record, result } = await this.runVerifyCommand(ws.dir, iteration);
    this.state.verifications.push(record);
    await writeFile(join(this.runDir, `verify-${this.state.verifications.length}.log`), `$ ${record.command}\n${result.output}\nexit=${record.exitCode} timedOut=${record.timedOut}\n`);
    await this.emit(record.passed ? "verify-passed" : "verify-failed", `${record.command} -> ${record.timedOut ? "timeout" : `exit ${record.exitCode}`} (${Math.round(record.durationMs / 1000)}s)`);
    await this.save();
    return record;
  }

  /**
   * FNXC:AutonomousRunScope 2026-12-23-07:45:
   * One file-scope repair step of verifyWithRepairs: true when the work tree violates the operator scope and a repair turn was run (the caller re-verifies), false when it is within scope.
   * The violation spends the shared repair budget and feeds the shared stagnation rules; `verifyCommand` names the verification that just passed, so the coder is told the files came from running it.
   */
  private async scopeRepair(ws: Workspace, iteration: number, maxRepairs: number, attempts: RepairAttempt[], verifyCommand?: string): Promise<boolean> {
    if (!this.options.sourceScope) return false;
    const scope = this.authorizedScope();
    const found = await sourceScopeViolations(ws, scope, (await stagedCandidate(ws)).tree);
    if (!found.length) return false;
    /*
    FNXC:AutonomousRunScope 2026-12-23-09:44:
    Controlled expansion: a violation inside the operator's envelope (not protected, not denied, under the cap) is granted instead of repaired, recorded with whether the plan anticipated it, and persisted before anything else runs.
    Everything else (explicit operator paths with another action, protected paths, deletions, modes, copies, binaries, paths outside the envelope or over the cap) still goes back to the coder exactly as before.
    */
    const { grants, refused: violations } = classifyViolations(this.options.sourceScope.expansion, scope.baseFiles, this.state.scopeGrants ?? [], found, this.state.plan?.files);
    if (grants.length) {
      this.state.scopeGrants = [...(this.state.scopeGrants ?? []), ...grants];
      await this.save();
      await this.emit("scope-grant", `granted ${grants.length} file(s) inside the operator expansion envelope (${this.state.scopeGrants.length}/${this.options.sourceScope.expansion!.maxFiles}): ${grants.map(g => `${g.path} (${g.action}${g.anticipated ? ", planned" : ", unplanned"})`).join(", ")}`, "coder");
    }
    if (!violations.length) return false;
    const listed = violations.map((v) => `${v.path} (${v.kind})`).join(", ");
    await this.emit("scope-violation", `file scope refused the change ${verifyCommand ? `after verification (${verifyCommand})` : "after the coder turn"}: ${listed}`, "coder");
    attempts.push({ diffSha256: await diffFingerprint(ws), outcome: "scope", signature: sha256(canonicalJson(violations)) });
    /*
    FNXC:AutonomousRunScope 2026-12-23-23:49:
    Supplemental assignment (.gitattributes delivery semantics, DealSpec#23): a violation the coder will not remove ends the run fail-closed before review, so the failure must name what was refused, in the delivery gate's own words, instead of only "the repair left the patch unchanged".
    Protected paths (.gitattributes, .gitmodules, CI config, generated output; isProtectedPath) can never be authorized by the operator map or granted by expansion, because the controller cannot guarantee that their attributes, filters or normalization leave the approved content and candidate identity intact; they are refused, never delivered.
    */
    const refusal = `unauthorized change, copy or mode at ${violations.map((v) => `${v.path}${isProtectedPath(v.path) ? " (protected path: never authorized or granted)" : ""}`).join(", ")}`;
    const stall = detectRepairStagnation(attempts);
    if (stall) await this.stall({ ...stall, message: `${stall.message}; ${refusal}` });
    if (iteration >= maxRepairs) throw new RunFailure(`file scope still violated after ${maxRepairs} repair attempts: ${refusal}`);
    const repairInstruction = scopeRepairPrompt(violations, scope.changes, verifyCommand, describeExpansion(this.options.sourceScope.expansion, this.state.scopeGrants));
    this.state.cursor = { step: "code", kind: "repair", prompt: repairInstruction, repairs: iteration + 1, attempts };
    await this.enter("coding");
    await this.emit("repair", `repair attempt ${iteration + 1}/${maxRepairs} (file scope)`, "coder");
    await this.coderTurn(repairInstruction);
    await this.enter("verifying");
    return true;
  }

  /**
   * FNXC:AutonomousRunInterfaceCoverage 2026-12-23-10:20:
   * After verification passes, every endpoint the assignment specifies must have an exercising candidate test; uncovered endpoints go back to the coder once (autonomous correction), and whatever stays uncovered is handed to the reviewer, who must probe it.
   * A text heuristic never fails the run by itself (see interface-coverage.ts).
   */
  private async interfaceCoverageCorrection(ws: Workspace, iteration: number, attempts: RepairAttempt[], verifyCommand: string): Promise<boolean> {
    const endpoints = specEndpoints(this.state.task);
    if (!endpoints.length) return false;
    const uncovered = uncoveredEndpoints(endpoints, await testSources(ws.dir));
    const corrections = this.state.interfaceCoverage?.corrections ?? 0;
    this.state.interfaceCoverage = { endpoints: endpoints.map(formatEndpoint), uncovered: uncovered.map(formatEndpoint), corrections };
    await this.save();
    if (!uncovered.length) return false;
    if (corrections >= 1) {
      await this.emit("interface-coverage-unresolved", `${uncovered.length} specified endpoint(s) still have no exercising test after the correction; the reviewer must probe them: ${uncovered.map(formatEndpoint).join(", ")}`, "coder");
      return false;
    }
    this.state.interfaceCoverage.corrections = 1;
    const instruction = interfaceCoveragePrompt(uncovered, verifyCommand);
    this.state.cursor = { step: "code", kind: "repair", prompt: instruction, repairs: iteration + 1, attempts };
    await this.save();
    await this.emit("interface-coverage", `${uncovered.length} of ${endpoints.length} specified endpoint(s) have no exercising test: ${uncovered.map(formatEndpoint).join(", ")}`, "coder");
    await this.enter("coding");
    await this.coderTurn(instruction);
    await this.enter("verifying");
    return true;
  }

  /** Verify (tests, then the behavioral differential when configured); on failure feed the evidence back to the coder and retry, bounded by maxRepairIterations. */
  private async verifyWithRepairs(ws: Workspace): Promise<VerificationRecord | undefined> {
    await this.enter("verifying");
    /*
    FNXC:AutonomousRunRecovery 2026-12-23-18:10:
    Operator direction: one unsuccessful repair is not an inability to complete. The default repair budget is 6 (was 3): the stagnation rules (unchanged, oscillating or repeated failures, non-improving measurements) stop hopeless loops, so a fixed small cap mostly cut off repairs that were still progressing. Spend and time remain bounded by the run's cost and duration limits.
    */
    const maxRepairs = this.options.maxRepairIterations ?? DEFAULT_MAX_REPAIRS;
    const outcomes: Array<"tests" | "differential" | "pass"> = [];
    // FNXC:AutonomousRunStagnation 2026-12-21-09:33: patch hash and failure signature after each verification of this loop; a stall stops the loop before the next repair turn is spent.
    const attempts: RepairAttempt[] = [...(this.state.cursor?.attempts ?? [])];
    // Repair turns already used by this verification step before an interruption still count toward the limit.
    for (let iteration = this.state.cursor?.repairs ?? 0; ; iteration++) {
      /*
      FNXC:AutonomousRunScope 2026-12-23-07:45:
      Operator directive after M1 live run 51277139284: check file scope right after every coder turn (first turn, repairs and post-review revisions all enter here), before verification and before the reviewer.
      A violation goes back to the coder with each offending path, its kind and the permitted paths, as a repair that spends the same repair budget; the attempts list feeds the existing stagnation rules, so a repeated or oscillating violation stalls instead of looping.
      Approval, commit and the delivery clone still refuse through checkSourceTree; the coder has only the shell worker tool, so this post-turn check also covers files created indirectly by commands.
      */
      if (await this.scopeRepair(ws, iteration, maxRepairs, attempts)) continue;
      let record = await this.verifyOnce(ws, iteration);
      // An inadequate verifier is replaced, not repaired: the coder cannot change the verify command, so a code repair could only stall.
      while (record && this.inadequateVerifier(record)) {
        await this.replaceInadequateVerifier(ws, record);
        record = await this.verifyOnce(ws, iteration);
      }
      const differential = record && !record.passed ? undefined : await this.differentialCheck(ws);
      outcomes.push(record && !record.passed ? "tests" : differential && !differential.passed ? "differential" : "pass");
      if ((!record || record.passed) && (!differential || differential.passed)) {
        // FNXC:AutonomousRunScope 2026-12-23-07:54: Claude-2 R1 review (R1-a): verification runs in the writable workspace, so a file the verify command creates (e.g. a default ./data.json) is re-checked here, before review, instead of failing at approval.
        if (record && await this.scopeRepair(ws, iteration, maxRepairs, attempts, record.command)) continue;
        if (record && iteration < maxRepairs && await this.interfaceCoverageCorrection(ws, iteration, attempts, record.command)) continue;
        return record;
      }
      const failingTests = Boolean(record && !record.passed);
      const measurement = failingTests ? measureFailure(record!.outputTail, record!.exitCode, record!.timedOut) : undefined;
      attempts.push({
        diffSha256: await diffFingerprint(ws),
        outcome: failingTests ? "tests" : "differential",
        signature: failingTests ? failureSignature(record!.outputTail, record!.exitCode, record!.timedOut) : differential ? failureSignature(differential.coderText, 1, false) : undefined,
        // Differential reports embed generated inputs, whose numbers are not a measured objective.
        ...(measurement === "invalid" ? { invalidMeasurement: true } : measurement ? { measurement } : {}),
      });
      // Tests pass but behavior differs and the coder claims that is unavoidable: let the independent reviewer assess the claim instead of demanding repairs.
      if ((!record || record.passed) && this.conflictClaim && this.conflictClaim.conflictingCriteria.includes(this.differentialCriterion())) {
        await this.emit("differential-conflict", "the behavioral differential still differs and the coder claims a requirement conflict; sending the claim to independent review", "coder");
        return record;
      }
      // Require a fresh second verification on the unchanged binary patch
      // before refusing another model repair; never re-use an old test result.
      const redundant = failingTests
        ? detectUnchangedFailingRepair(attempts, this.state.verifications, Boolean(this.conflictClaim))
        : undefined;
      const stall = redundant ?? ((!this.conflictClaim || failingTests) ? detectRepairStagnation(attempts) : undefined);
      /*
      FNXC:AutonomousRunStagnation 2026-12-23-17:55:
      Claude-3 review of #130: an unchanged failing repair stalled the run before persistent-regression escalation could act, so a low-effort coder that answered a failing test with no change never got a stronger attempt.
      Operator priority: correct completion and recovery from recoverable failures outrank inference savings. Like the review-stall rule, stagnation never preempts an intervention that is still due: when this failure streak is due its one escalation and a higher rung exists, the stall is deferred and the repair runs escalated.
      Bounded: persistent-regression fires once per streak, so an escalated repair that changes nothing again stalls on the next verification. Fixed-level runs (no higher rung) stall immediately as before.
      */
      const reasoning = this.state.reasoning;
      const escalationDue = Boolean(stall) && iteration < maxRepairs && reasoning !== undefined && persistentRegression(outcomes)
        && nextRung(reasoning) !== undefined && !pendingEscalation(reasoning, this.state.reviews.length);
      if (stall && escalationDue) await this.emit("stall-deferred", `${stall.kind}: ${stall.message}; one escalated repair is still due before the loop is declared stalled`, "coder");
      else if (stall) await this.stall(stall);
      if (iteration >= maxRepairs) {
        throw new CandidateFailure(record && !record.passed
          ? `verification still failing after ${maxRepairs} repair attempts: ${record.command}`
          : `behavioral differential still failing after ${maxRepairs} repair attempts`);
      }
      const [beforeLast, last] = [attempts.at(-2), attempts.at(-1)];
      const history = beforeLast && last ? repairHistoryNote(iteration + 1, beforeLast.diffSha256 === last.diffSha256, beforeLast.outcome === last.outcome && beforeLast.signature !== undefined && beforeLast.signature === last.signature) : "";
      const repairInstruction = (record && !record.passed
        ? repairPrompt(record.command, record.outputTail, record.exitCode, record.timedOut)
        : differentialRepairPrompt(differential!.coderText)) + history;
      this.state.cursor = { step: "code", kind: "repair", prompt: repairInstruction, repairs: iteration + 1, attempts };
      await this.enter("coding");
      if (persistentRegression(outcomes)) await this.escalate("persistent-regression", `${outcomes.at(-1) === "tests" ? `verification (${record?.command})` : "behavioral differential"} failed twice in a row`);
      await this.emit("repair", `repair attempt ${iteration + 1}/${maxRepairs}${differential && !differential.passed ? " (behavioral differential)" : ""}`, "coder");
      await this.coderTurn(repairInstruction);
      await this.enter("verifying");
    }
  }

  /*
  FNXC:AutonomousRunDifferential 2026-12-21-01:08:
  The spec is validated and self-checked (base against base) before any code is written: a spec that cannot run, or that sees differences between identical revisions (nondeterminism, wrong import path), would otherwise blame the coder.
  A planner spec gets one correction turn; if it still fails, differential checking is disabled visibly (event, report, reviewer context), never silently. An operator spec that fails is a run failure.

  FNXC:AutonomousRunDifferential 2026-12-22-02:31:
  Re-enabled on the sandboxed driver (differential/runner.ts): the driver and both revision workers run in the verified OS sandbox inside this run's cgroup, with the private base and the candidate mounted read-only.
  A spec with generated inputs needs Hypothesis, which the sandbox cannot install, so it is refused like any other unusable spec unless the caller names an interpreter that has it (the `differentialDriverPython` run option; the CLI exposes no flag for it).
  */
  private async setupDifferential(ws: Workspace, planner: RoleAgent): Promise<void> {
    const operator = this.options.differentialSpec !== undefined;
    let raw = operator ? this.options.differentialSpec : this.options.differential === false ? undefined : this.state.plan?.differential;
    /*
    FNXC:AutonomousRunDifferential 2026-12-22-03:41:
    --no-differential is an operator opt-out of the behavior-preservation gate, and it stays an opt-out: the run is not refused.
    When the planner had declared a differential, discarding it silently hid from the reviewer and the report that behavior preservation was never checked (the offline-eval regression-without-differential false approval delivered with no trace of the skipped gate).
    The declined spec is recorded as disabled, so the event, the reviewer context and report.md all say so.
    */
    if (!operator && this.options.differential === false && this.state.plan?.differential != null) {
      const reason = "the operator disabled differential checking (--no-differential); behavior preservation of existing code is unverified";
      this.state.differential = { source: "planner", disabledReason: reason };
      await this.emit("differential-disabled", reason);
      return;
    }
    if (raw === undefined || raw === null) return;
    const source = operator ? "operator" : "planner";
    await this.prepareBaseSnapshot(ws);
    // Dependencies first: the self-check imports the project in the run venv.
    await this.maybeInstall(ws);
    const disable = async (reason: string) => {
      if (operator) throw new RunFailure(`operator differential spec unusable: ${reason}`);
      this.state.differential = { source, disabledReason: reason };
      await this.emit("differential-disabled", reason);
    };
    if (!this.state.baseSnapshot) return disable("no base checkout is available (empty remote)");
    // Controller-private base: a separate detached checkout whose path is never shown to the coder, verified unmodified before every comparison.
    try {
      this.differentialBase = await snapshotBase(objectsDirOf(ws), ws.baseCommit, join(this.runDir, "differential", "base"));
    } catch (error) {
      return disable(`could not create the private base checkout: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const spec = normalizeDifferentialSpec(raw);
        await ensureDriverPython(spec, "", this.projectPython(), this.options.differentialDriverPython);
        const selfCheck = await this.runDifferentialOnce(spec, this.differentialBase, "self-check.json");
        const vacuous = selfCheck.passed ? selfCheck.vacuity : undefined;
        if (selfCheck.passed && !vacuous) {
          this.state.differential = { source, spec, selfCheck };
          this.state.plan!.acceptanceCriteria.push(DIFFERENTIAL_CRITERION);
          await this.emit("differential", `${source} spec ready: base-vs-base self-check compared ${selfCheck.checked} inputs in ${selfCheck.seconds}s`);
          return;
        }
        problem = vacuous
          ? `the spec cannot detect behavioral changes: ${vacuous}\n${selfCheck.text}`
          : `the spec reports differences between two identical copies of the original code (nondeterministic call, or wrong setup/path):\n${selfCheck.text}`;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      if (operator || attempt >= 1) return disable(problem.slice(0, 2000));
      await this.emit("differential-fix", "asking the planner to correct its differential spec");
      const fix = await this.turn(planner, `The "differential" spec in your plan cannot be used:\n${problem.slice(0, 3000)}\nReply with ONE fenced json block containing only the corrected differential spec object (or null if differential checking does not apply).`);
      const json = extractJson(fix.text);
      raw = json && "differential" in json ? json.differential : json;
      if (raw === undefined || raw === null) return disable("planner withdrew the differential spec");
    }
  }

  private projectPython(): string {
    return this.state.pythonEnv ? join(this.state.pythonEnv, "bin", "python") : "/usr/bin/python3";
  }

  private differentialBase = "";

  /** Fails the run if the private base checkout no longer matches the base commit (it is the reference for every comparison). */
  private async assertDifferentialBaseIntact(ws: Workspace): Promise<void> {
    const base = this.differentialBase || join(this.runDir, "differential", "base");
    const intact = await treeMatchesBase(objectsDirOf(ws), base, ws.baseCommit).catch(() => false);
    if (!intact) throw new RunFailure("the differential base checkout was modified (it no longer holds exactly the base commit's files); comparisons would be meaningless");
    this.differentialBase = base;
  }

  private async runDifferentialOnce(spec: DifferentialSpec, candidateDir: string, reportName: string): Promise<DifferentialSummary> {
    const workDir = join(this.runDir, "differential");
    const projectPython = this.projectPython();
    const base = this.differentialBase;
    const report = await runDifferential({ spec, workDir, baseDir: base, candidateDir, projectPython, driverPython: this.options.differentialDriverPython, reportName, timeoutMs: this.clampToDeadline(15 * 60_000) });
    const text = formatDifferentialReport(report, spec, (args) => reproCommand({ workDir, baseDir: base, candidateDir, projectPython }, args));
    const coderText = formatDifferentialReport(report, spec, (args) => `${candidateSnippet(spec, args)}   (run in your checkout; JSON null/true/false map to None/True/False)`);
    // A candidate that cannot be imported (crash or hang at import) is the coder's to fix; any other driver or fuzzing error is infrastructure, not a regression.
    const candidateFault = /^candidate (setup failed|worker did not start)/.test(report.error ?? "");
    const error = report.error ?? (report.fuzz?.error ? `fuzzing error: ${report.fuzz.error}` : undefined);
    return { passed: report.passed, checked: report.checked ?? 0, seconds: report.seconds ?? 0, error, infrastructureError: Boolean(error) && !candidateFault, vacuity: vacuityProblem(report), text, coderText, reportPath: join(workDir, reportName) };
  }

  /** Base checkout vs the coder's workspace; undefined when no differential spec is active. */
  private async differentialCheck(ws: Workspace): Promise<DifferentialSummary | undefined> {
    const spec = this.state.differential?.spec;
    if (!spec) return undefined;
    this.state.differentials ??= [];
    await this.assertDifferentialBaseIntact(ws);
    const summary = await this.runDifferentialOnce(spec, ws.dir, `report-${this.state.differentials.length + 1}.json`);
    this.state.differentials.push(summary);
    await this.emit(summary.passed ? "differential-passed" : "differential-failed", `${summary.checked} inputs in ${summary.seconds}s${summary.error ? ` — ${summary.error.slice(0, 200)}` : ""}`);
    await this.save();
    if (summary.infrastructureError) throw new RunFailure(`behavioral differential could not run (infrastructure error, not a regression): ${summary.error?.slice(0, 500)}`, "failed", true);
    return summary;
  }

  /** 1-based id of the behavior-preservation criterion, or 0 when no differential is active. */
  private differentialCriterion(): number {
    return (this.state.plan?.acceptanceCriteria.findIndex((c) => c.startsWith(DIFFERENTIAL_CRITERION)) ?? -1) + 1;
  }

  /** Files left out of the current review round's diff; an approval must attest inspecting each (see review-diff.ts). */
  private reviewMustInspect: string[] = [];
  /** Criteria an earlier round of this session judged unmet on the identical diff; an approval of them needs a justified reversal (see ReversalGuard). */
  private reviewReversal: ReversalGuard | undefined;
  /** Fingerprint of the tree the current review round was shown (set before the diff is rendered, checked after it and again at approval). */
  private reviewedFingerprint: string | undefined;

  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:06:
   * The staged phase: one coder turn per task in dependency order through the pipeline's own coder turn and verifyWithRepairs (scope, tests, differential, stagnation and repair budget all apply per task).
   * After a resume the first turn of the fresh coder session is wrapped in the recovery prompt (assignment, criteria, files on disk keep earlier work). When every task is verified the cursor moves to verification, and the existing review loop judges the whole change.
   */
  /**
   * FNXC:AutonomousRunPlanning 2026-12-23-10:14:
   * Evidence for replanning comes only from the controller's own observations: deliverables still unchanged after the repair turn, verification or the behavioral differential still failing after the repair budget (with the last command output), file scope still violated, or a stalled repair loop.
   * Provider errors, timeouts, spending limits and sandbox refusals return undefined, so they propagate unchanged.
   */
  private replanEvidence(error: unknown): string | undefined {
    if (error instanceof StagedTaskFailure) return `Deliverables still not changed after a repair turn: ${error.missing.join(", ")}.`;
    if (!(error instanceof RunFailure) || error.failureClass) return undefined;
    const exhausted = /^(verification still failing|behavioral differential still failing|file scope still violated) after \d+ repair attempts/.test(error.message);
    if (!exhausted && error.outcome !== "stalled") return undefined;
    const last = this.state.verifications.at(-1);
    return `${error.message}${last && !last.passed ? `\nLast verification \`${last.command}\` (exit ${last.exitCode}${last.timedOut ? ", timed out" : ""}):\n${last.outputTail.slice(-3000)}` : ""}`;
  }

  private async runStaged(ws: Workspace, tasks: PlanTask[], resumed: boolean): Promise<void> {
    await this.enter("coding");
    const lead = this.state.cursor?.step === "code" && this.state.cursor.kind === "initial" ? this.state.cursor.prompt : undefined;
    // A resumed run starts a fresh coder session: the existing recovery wrapping (coderTurn) prefixes its first staged turn with the assignment and criteria, exactly once.
    if (resumed) this.coderNeedsRecovery = true;
    const fx: StagedEffects = {
      coderTurn: async (prompt) => {
        this.state.cursor = { step: "code", kind: "task", prompt };
        await this.save();
        await this.coderTurn(prompt);
      },
      verify: async () => (await this.verifyWithRepairs(ws))?.command,
      changedFiles: () => changedFiles(ws),
      fingerprint: async (paths) => Object.fromEntries(await Promise.all(paths.map(async (p) => [p, await readFile(join(ws.dir, p)).then((b) => createHash("sha256").update(b).digest("hex"), () => null)] as const))),
      emit: (type, message) => this.emit(type, message, "coder"),
      save: async (progress, inProgress) => { this.state.taskProgress = progress; this.state.stagedTask = inProgress; await this.save(); },
      concurrentCoderTurn: (prompt, _taskId, replay) => this.concurrentCoderTurn(ws, prompt, replay),
    };
    const parallel = Math.max(1, Math.min(MAX_PARALLEL_TASKS, this.options.parallelTasks ?? 1));
    const opts = { verifyCommand: this.state.verifyCommand, firstLead: lead, resumeTask: resumed ? this.state.stagedTask : undefined, ...(parallel > 1 ? { parallel } : {}) };
    const maxReplans = Math.max(0, Math.min(MAX_REPLANS, this.options.maxReplans ?? 0));
    let planner: RoleAgent | undefined;
    try {
      if (!maxReplans) {
        this.state.taskProgress = await runStagedTasks(tasks, this.state.taskProgress ?? {}, fx, opts);
      } else {
        /*
        FNXC:AutonomousRunPlanning 2026-12-23-10:14:
        Replanning reuses the planner role (same model, first reasoning rung, same spending guard) in a fresh session that is opened only when a replan is needed.
        Deliverables of a revised graph must stay within the plan's files and the operator's source scope; the delivery gate still enforces the scope independently.
        */
        const files = [...new Set([...(this.state.plan?.files ?? []), ...Object.keys(this.options.sourceScope?.changes ?? {})])];
        const frontendGuide = this.options.browserReview !== false && !this.options.skipReview && this.options.reviewMode !== "static";
        const result = await runStagedWithReplanning(tasks, this.state.taskProgress ?? {}, {
          ...fx,
          plannerTurn: async (prompt) => {
            planner ??= await this.agent("planner", plannerSystemPrompt(frontendGuide) + `\n${TASK_GRAPH_GUIDE}`, ws.dir);
            const turn = await this.turn(planner, prompt);
            if (turn.error) throw new RunFailure(`planner failed during replanning: ${turn.error}`, "failed", true);
            return turn.text;
          },
          extract: (text) => extractJson(text) as Record<string, unknown> | undefined,
          evidenceFor: async (error) => this.replanEvidence(error),
          saveReplan: async (revised, record) => {
            this.state.plan = { ...this.state.plan!, tasks: revised };
            this.state.replans = [...(this.state.replans ?? []), record];
            // The stall that triggered this replan belonged to the replaced task; the run continues on the revised graph.
            if (this.state.stagnation?.phase !== "review") this.state.stagnation = undefined;
            await writeFile(join(this.runDir, "plan.json"), `${JSON.stringify(this.state.plan, null, 2)}\n`);
            await this.save();
          },
        }, { ...opts, maxReplans, done: this.state.replans?.length ?? 0, files, guide: `Every deliverable must be one of these files: ${files.join(", ")}.` });
        this.state.taskProgress = result.progress;
      }
    } catch (error) {
      if (error instanceof StagedTaskFailure) throw new RunFailure(`${error.message}; verified tasks are kept for resume or replanning`, "failed", true);
      throw error;
    } finally {
      await planner?.dispose();
    }
    this.state.stagedTask = undefined;
    this.state.stagedComplete = true;
    this.state.cursor = { step: "verify" };
    await this.save();
  }

  private async implementVerifyReview(ws: Workspace): Promise<void> {
    if (this.done("reviewing")) return;
    await this.prepareBaseSnapshot(ws);
    this.coderFactory = () => this.agent("coder", CODER_SYSTEM_PROMPT, ws.dir, undefined, () => this.state.baseSnapshot ? [this.state.baseSnapshot] : []);
    this.coder = await this.coderFactory();
    this.seenCoderCompactions = this.state.compactions?.coder ?? 0;
    const interrupted = this.state.cursor;
    this.coderNeedsRecovery = !!interrupted && interrupted.step !== "code";
    if (interrupted) {
      await this.emit("recovery", `continuing the interrupted ${interrupted.step} step${interrupted.step === "code" ? ` (the ${interrupted.kind ?? "coder"} instruction is replayed in a fresh coder session)` : interrupted.step === "review" ? " (verification runs again, then a fresh independent review)" : " (verification runs again)"}`, "coder");
    } else {
      const pending = this.state.pendingDecision;
      const report = pending && this.state.tradeoffs?.find((t) => t.id === pending.interruptId);
      const decision = pending && this.state.decisions?.find((d) => d.interruptId === pending.interruptId);
      if (pending && report && decision) {
        await this.emit("decision-applied", `${report.id}: implementing alternative ${decision.choice}${pending.implementedAlready ? " (already implemented by the preserved candidate)" : ""}`, "coder");
        // A pause implies only the conflicting criteria were unmet, so the last review's issues restate the conflict the operator just ruled on; they are not forwarded.
        this.state.cursor = { step: "code", kind: "decision", prompt: decisionResumePrompt(this.state.task, this.state.plan!, report, decision, pending.implementedAlready) };
        this.state.pendingDecision = undefined;
      } else {
        this.state.cursor = { step: "code", kind: "initial", prompt: codingPrompt(this.state.task, this.state.plan!, this.state.verifyCommand, this.resumed, this.state.repoMap && "text" in this.state.repoMap ? this.state.repoMap.text : undefined, this.options.sourceScope && this.authorizedScope().changes, describeExpansion(this.options.sourceScope?.expansion, this.state.scopeGrants)) +
          (this.state.requirements?.length ? "\n\nStable requirement identifiers (do not omit any):\n" + this.state.requirements.map(r => `[${r.id}] ${r.source}: ${r.criterion}`).join("\n") : "") };
      }
      await this.save();
    }

    const maxRounds = this.options.skipReview ? 0 : this.options.maxReviewRounds ?? 2;
    // Round limits, grace and stall detection count only reviews since the last operator decision, from the recorded reviews (so they span interruptions).
    this.state.reviewBase ??= 0;
    const sessionReviews = () => this.state.reviews.slice(this.state.reviewBase ?? 0);
    let replay = interrupted?.step === "code";
    const stagedTasks = this.state.plan?.tasks;
    if (this.options.taskExecution === "staged" && !stagedTasks?.length && !this.state.stagedComplete) await this.emit("staged-tasks-unavailable", "staged execution needs a task graph (--task-graph); running the whole plan in one coder turn", "coder");
    if (this.options.taskExecution === "staged" && stagedTasks?.length && !this.state.stagedComplete) {
      await this.runStaged(ws, stagedTasks, Boolean(interrupted));
      replay = false;
    }
    for (;;) {
      const cursor = this.state.cursor!;
      if (cursor.step === "code" && !this.pendingDispute()) {
        await this.enter("coding");
        const instruction = cursor.prompt ?? "";
        await this.coderTurn(replay ? recoveryPrompt(this.state.task, this.state.plan!.acceptanceCriteria, instruction) : instruction);
        // Completion checkpoint and cursor advancement happen together in coderTurn.
      }
      replay = false;
      if (this.pendingDispute()) {
        // A pending dispute (just raised, or found on restart) is adjudicated once; its ruling decides the next step.
        const next = await this.adjudicateDispute(ws);
        if (next === "escalated") break;
        continue;
      }
      // A resumed review step verifies again first: the workspace may have changed while the run was down.
      if (this.state.cursor!.step === "review") this.state.cursor = { step: "verify" };
      const verification = await this.verifyWithRepairs(ws);
      this.state.cursor = { step: "review" };
      if (!this.done("coding")) await this.complete("coding");
      else await this.save();

      const files = await changedFiles(ws);
      this.state.filesChanged = files;
      if (files.length === 0) throw new RunFailure("the coder finished without changing any files");
      if (maxRounds === 0) {
        if (this.conflictClaim) throw new RunFailure("the coder claimed a requirement conflict but review is disabled, so it cannot be independently confirmed");
        await this.recordApproval(ws, 0);
        break;
      }
      await this.enter("reviewing");
      const claim = this.conflictClaim;
      this.conflictClaim = undefined;
      // Escalate once per claim, when it reaches the reviewer (repeating CONFLICT in repair turns does not escalate again).
      if (claim) await this.escalate("conflict-claim", `coder claims criteria ${claim.conflictingCriteria.join(" vs ")} conflict`, 2);
      let verdict = await this.review(ws, verification, claim);
      // The controller's differential is authoritative: an approval while it still fails is a revision request.
      const differentialFailing = Boolean(this.state.differential?.spec) && this.state.differentials?.at(-1)?.passed === false;
      if ((verdict.verdict === "approve" || verdict.escalation) && differentialFailing) {
        // A failing differential is a controller-observed ground, so it overrides an unsubstantiated-rejection escalation; a judgment escalation still goes to the operator.
        verdict = { ...verdict, verdict: "revise", ...clearUnsubstantiated(verdict), issues: [...verdict.issues, "The controller's behavioral differential still fails; every difference must be removed or the conflict independently confirmed."] };
      }
      /*
      FNXC:AutonomousRunReviewFindings 2026-12-25-01:41:
      L1: an operator judgment held by an earlier round stays unmet and blocks approval (fail closed). It is carried while controller-confirmed defects are still open, and escalates as soon as none is: an approval, a round with nothing confirmed left to fix, or another escalation.
      */
      const held = this.state.reviews.at(-1)?.pendingJudgments;
      if (held?.length) {
        const heldCriteria = new Set(held.flatMap((j) => j.criteria));
        const criteria = verdict.criteria.map((c) => (heldCriteria.has(c.id) ? { ...c, met: false } : c));
        const openConfirmed = differentialFailing || (verdict.findings ?? []).some((f) => isBlocking(f) && !f.escalate && f.validation?.status === "confirmed");
        const pending = [...held, ...(verdict.pendingJudgments ?? []).filter((j) => !held.some((h) => h.id === j.id))];
        // Ids and rounds only (A6): the findings' text is on the rounds that recorded them.
        const named = `judgment finding(s) ${pending.map((j) => `${j.id} (round ${j.round})`).join(", ")} need an operator decision`;
        verdict = verdict.verdict === "approve" || verdict.escalation || !openConfirmed
          ? { ...verdict, verdict: "revise", criteria, pendingJudgments: undefined, escalation: verdict.escalation ? `${verdict.escalation}; ${named}` : `${named}; the confirmed defects were corrected first`, escalationKind: verdict.escalationKind ?? "judgment" }
          : { ...verdict, criteria, pendingJudgments: pending };
      }
      const roundNumber = this.state.reviews.length + 1;
      this.state.reviews.push({
        round: roundNumber, verdict: verdict.verdict, summary: verdict.summary, issues: verdict.issues, criteria: verdict.criteria, diffSha256: await diffFingerprint(ws),
        ...(claim ? { conflictGenuine: verdict.conflictGenuine === true, conflictAssessment: verdict.conflictAssessment } : {}),
        ...(verdict.findings ? { findings: verdict.findings, falsePositives: verdict.falsePositives ?? [], recheck: verdict.recheck === true } : {}),
        ...(verdict.escalation && verdict.verdict === "revise" ? { escalation: verdict.escalation } : {}),
        ...(verdict.reversals ? { reversals: verdict.reversals } : {}),
        ...(verdict.incompleteAssessment ? { incompleteAssessment: verdict.incompleteAssessment } : {}),
        ...(verdict.malformedRepair ? { malformedRepair: verdict.malformedRepair } : {}),
        ...(verdict.requirementConsistency ? { requirementConsistency: verdict.requirementConsistency } : {}),
        ...(verdict.priorFindingChecks ? { priorFindingChecks: verdict.priorFindingChecks } : {}),
        ...(verdict.pendingJudgments?.length && !verdict.escalation ? { pendingJudgments: verdict.pendingJudgments } : {}),
        ...(verdict.judgmentResolution ? { judgmentResolution: verdict.judgmentResolution } : {}),
      });
      if (this.state.requirements) {
        this.state.requirements = withReviewAssessments(this.state.requirements, roundNumber, verdict.criteria);
      }
      // Escalations judged by this round get its final disposition: "tradeoff_required" when it pauses, else the recorded verdict.
      const claimSettled = claim ? verdict.conflictGenuine === true : undefined;
      const settle = (disposition: string) => {
        this.recordFinalDecision(roundNumber, disposition, verdict);
        return noteEscalationOutcomes(this.state.reasoning!, roundNumber, disposition, claimSettled);
      };
      await this.emit("review", `round ${roundNumber}: ${verdict.verdict}${verdict.issues.length ? ` (${verdict.issues.length} issues)` : ""} — ${verdict.summary}`, "reviewer");
      // The round is saved together with what follows from it (approval, pause, or the next coder instruction), so an interruption never leaves a recorded round without its consequence.
      // Criteria judged unmet (or not assessed) this round; a trade-off may only stop the run when nothing outside the conflict is left to fix.
      const unmet = (this.state.plan?.acceptanceCriteria ?? []).map((_, i) => i + 1).filter((id) => verdict.criteria?.find((c) => c.id === id)?.met !== true);
      const onlyConflictUnmet = (conflict: TradeoffClaim) => unmet.every((id) => conflict.conflictingCriteria.includes(id));
      const confirmed = claim && verdict.conflictGenuine === true;
      // An approval that also confirms the conflict contradicts itself (the candidate implements a violating alternative): the operator decides.
      if (verdict.verdict === "approve" && !confirmed) {
        settle("approve");
        await this.recordApproval(ws, roundNumber);
        break;
      }
      // A confirmed trade-off that explains every unmet criterion takes precedence: the operator decides the conflict either way.
      const escalation = this.state.reviews.at(-1)!.escalation;
      if (escalation && !(confirmed && onlyConflictUnmet(claim))) {
        settle("review_escalated");
        this.state.outcome = "review_escalated";
        await this.emit("review-escalated", `round ${roundNumber}: ${escalation}; the candidate is not approved (any delivery is an unverified draft)`, "reviewer");
        break;
      }
      const judged = this.state.reviews.at(-1)!;
      if (judged.pendingJudgments?.length) await this.emit("judgment-pending-fixes", `judgment finding(s) ${judged.pendingJudgments.map((j) => j.id).join(", ")} await an operator decision and block approval; the controller-confirmed defects go to the coder first`, "reviewer");
      if (judged.judgmentResolution) await this.emit("judgment-resolution", `judgment finding(s) ${judged.judgmentResolution.findings.join(", ")} are technically resolvable: one autonomous verification attempt for criteria ${judged.judgmentResolution.criteria.join(", ")} before any operator decision`, "reviewer");
      /*
      FNXC:AutonomousRunStagnation 2026-12-21-09:56:
      A round that judged a conflict claim is never a stall: a refutation is new information the coder has not seen yet, even when it left the patch unchanged while claiming.
      Trend stalls (repeated findings, no progress) wait until the existing redesign round has been tried and are skipped while the review is converging by the grace rule, so the diagnostic never contradicts a "converging" decision.

      FNXC:AutonomousRunStagnation 2026-12-21-10:03:
      Stagnation never preempts an existing intervention: while the one redesign round is still due (a flat review trend), nothing is declared stalled; the redesign is tried first.
      */
      /*
      FNXC:AutonomousRunDispute 2026-12-24-10:59:
      The round after a dismissal reviews a deliberately unchanged patch: the binding ruling is new information, like a judged conflict claim, so it is neither a stall nor a redesign trigger.
      Without this, a genuinely new defect found on that diff stalled the run (unchanged_patch), or a redesign replayed the dismissed finding to the coder, whose renewed objection then ended the run blocked.
      */
      const afterDismissal = (this.state.disputes ?? []).some((d) => d.status === "settled" && d.round === roundNumber - 1 && d.rulings?.some((r) => r.decision === "dismiss"));
      const redesignDue = !afterDismissal && reviewStalled(sessionReviews()) && (this.state.redesignRounds ?? 0) === 0;
      const trendChecks = (this.state.redesignRounds ?? 0) > 0 && !grantGraceRound(sessionReviews(), maxRounds);
      const reviewStall = !claim && !afterDismissal && !redesignDue && verdict.verdict !== "tradeoff" ? detectReviewStagnation(sessionReviews().map((r) => this.reviewSnapshot(r)), { trend: trendChecks }) : undefined;
      if (reviewStall) {
        settle("stalled");
        this.state.stagnation = reviewStall;
        this.state.outcome = "stalled";
        await this.emit("stalled", `${reviewStall.kind}: ${reviewStall.message}; the candidate is not approved (any delivery is an unverified draft)`, "reviewer");
        break;
      }
      let otherDefects = false;
      if (confirmed) {
        if (onlyConflictUnmet(claim)) {
          settle("tradeoff_required");
          this.state.cursor = undefined;
          await this.raiseTradeoff(ws, claim, "coder", verdict.conflictAssessment ?? verdict.summary);
        }
        otherDefects = true;
        await this.emit("conflict-confirmed-pending-fixes", `the reviewer confirmed the conflict, but criteria ${unmet.filter((id) => !claim.conflictingCriteria.includes(id)).join(", ")} must be fixed first`, "reviewer");
      } else if (verdict.verdict === "tradeoff" && verdict.tradeoff) {
        if (onlyConflictUnmet(verdict.tradeoff)) {
          settle("tradeoff_required");
          this.state.cursor = undefined;
          await this.raiseTradeoff(ws, verdict.tradeoff, "reviewer");
        }
        otherDefects = true;
        // Not paused: the round is a revision request, so its findings feed prior-review checks, stall and grace detection.
        this.state.reviews.at(-1)!.verdict = "revise";
        await this.emit("tradeoff-pending-fixes", `the reviewer reported a trade-off, but criteria ${unmet.filter((id) => !verdict.tradeoff!.conflictingCriteria.includes(id)).join(", ")} must be fixed first`, "reviewer");
      } else if (claim) {
        this.state.conflictClaims = (this.state.conflictClaims ?? 0) + 1;
        await this.emit("conflict-refuted", (verdict.conflictAssessment ?? "the reviewer did not confirm the conflict").slice(0, 400), "reviewer");
      }
      settle(this.state.reviews.at(-1)!.verdict);
      const refuted = Boolean(claim) && !confirmed;
      const lead = refuted
        ? `${conflictRefutedPrompt(verdict.conflictAssessment ?? verdict.summary)}\n\n`
        : otherDefects ? "The requirement conflict was confirmed, but other acceptance criteria are still unmet. Fix those first (keep the alternative you implemented); if the conflict remains afterwards, report it again with the CONFLICT status.\n\n" : "";
      const reviews = sessionReviews();
      const round = reviews.length;
      const trend = reviews.slice(-2).map((r) => r.issues.length).join(" -> ");
      const stalled = !afterDismissal && reviewStalled(reviews);
      const redesign = stalled && (this.state.redesignRounds ?? 0) === 0;
      const converging = grantGraceRound(reviews, maxRounds);
      const withinGraceCap = reviews.length < maxRounds + MAX_GRACE_REVIEW_ROUNDS;
      // FNXC:AutonomousRunDispute 2026-12-24-10:59: a round spent on a finding the adjudicator dismissed was the reviewer's error, so the next round may use the existing grace round (same cap) to let the coder fix a genuinely new defect.
      if (round >= maxRounds && !converging && !(redesign && withinGraceCap) && !(afterDismissal && withinGraceCap)) {
        // FNXC:AutonomousRunReviewFindings 2026-12-25-01:41: an operator judgment still held at the round limit is an escalation, not a silent unapproved ending (L1).
        const heldAtCap = this.state.reviews.at(-1)!.pendingJudgments;
        this.state.outcome = heldAtCap?.length ? "review_escalated" : "unapproved";
        if (heldAtCap?.length) await this.emit("review-escalated", `judgment finding(s) ${heldAtCap.map((j) => j.id).join(", ")} still need an operator decision at the round limit`, "reviewer");
        if (otherDefects) await this.emit("conflict-unresolved", "a requirement conflict was confirmed but other criteria were still unmet at the round limit; see the review section of the report");
        await this.emit("unapproved", `reviewer did not approve after ${round} rounds (limit ${maxRounds}${round > maxRounds ? ` plus ${round - maxRounds} grace` : ""}); the candidate is not approved (any delivery is an unverified draft)`);
        break;
      }
      let resume: SpecCheckResume;
      if (redesign) {
        this.state.redesignRounds = (this.state.redesignRounds ?? 0) + 1;
        // Dismissed findings are retired: the redesign constraint set never replays them.
        const dismissed = (this.state.disputes ?? []).flatMap((d) => (d.rulings ?? []).filter((r) => r.decision === "dismiss").map((r) => r.findingId));
        const findings = reviews.filter((r) => r.verdict === "revise").map((r) => ({ round: r.round, summary: r.summary, issues: r.issues.filter((issue) => !dismissed.some((id) => issue.startsWith(`[${id} `))) }));
        resume = { kind: "redesign", lead, rounds: findings };
      } else {
        resume = { kind: "revision", lead, summary: verdict.summary, issues: verdict.issues };
      }
      this.state.cursor = this.resumeCursor(ws, resume);
      // LV10-1: confirmed findings whose expectation quotes no task text are checked against the specification before any coder turn (the pending check blocks the coder; see adjudicateDispute).
      await this.openSpecCheck(resume);
      if (stalled) await this.escalate("review-stall", `review findings ${trend}`);
      await this.save();
      if (round >= maxRounds) await this.emit("review-grace", afterDismissal && !converging && !redesign ? "the previous round was spent on a finding the adjudicator dismissed; granting one extra revision round" : converging ? `review findings are converging (${trend} issues${reviews.length >= 2 && criteriaProgress(reviews.at(-2)!, reviews.at(-1)!) ? "; more criteria met, none newly unmet" : ""}); granting one extra revision round` : `review stalled (${trend} issues); granting one redesign round`);
      if (redesign) await this.emit("review-redesign", `review stalled (${trend} issues); asking the coder to redesign from the root cause`, "coder");
    }
    this.state.cursor = undefined;
    await this.complete("reviewing");
  }

  /** A repair-loop stall ends the run (terminal, nothing committed or pushed). */
  private async stall(diagnostic: StagnationDiagnostic): Promise<never> {
    this.state.stagnation = diagnostic;
    await this.emit("stalled", `${diagnostic.kind}: ${diagnostic.message}`, "coder");
    throw new RunFailure(`${diagnostic.kind}: ${diagnostic.message}`, "stalled", false);
  }

  /** What a recorded review round left behind, for detectReviewStagnation: substantiated grounds and open problems (unmet criteria plus grounds, or free-text issues for a legacy verdict). */
  private reviewSnapshot(r: ReviewRecord): ReviewRoundSnapshot {
    const criteria = this.state.plan?.acceptanceCriteria ?? [];
    const unmet = criteria.filter((_, i) => r.criteria?.find((c) => c.id === i + 1)?.met !== true).length;
    const grounds = (r.findings ?? []).filter((f) => f.severity !== "minor" && f.validation?.status !== "not_reproduced");
    return { round: r.round, verdict: r.verdict, diffSha256: r.diffSha256, groundKeys: grounds.map(findingKey).filter((k): k is string => k !== undefined), openProblems: unmet + (r.findings ? grounds.length : r.issues.length) };
  }

  /** Fingerprint the approved change (see RunState.approval); saved with the approving round. */
  private async recordApproval(ws: Workspace, round: number): Promise<void> {
    // FNXC:AutonomousRunDispute 2026-12-24-10:40: an unadjudicated or unresolved dispute blocks approval; only a settled uphold/dismiss lets the ordinary gates decide.
    const open = (this.state.disputes ?? []).find((d) => d.status === "pending" || d.rulings?.some((r) => r.decision === "unresolved"));
    if (open) throw new RunFailure(`refusing to approve: dispute ${open.id} is ${open.status === "pending" ? "not yet adjudicated" : "unresolved"}`, "review_escalated");
    const { tree, fingerprint } = await stagedCandidate(ws);
    await checkSourceTree(ws, this.authorizedScope(), tree);
    // FNXC:AutonomousRunReview 2026-12-21-18:23: re-review of the audit fixes: approval fingerprinted the tree after the review, so a change made while the reviewer worked (by a process a command left running) was approved unseen. An approval must match the tree the reviewer was shown.
    if (round > 0 && this.reviewedFingerprint !== undefined && fingerprint !== this.reviewedFingerprint) {
      throw new RunFailure(`refusing to approve: the workspace changed while review round ${round} was in progress; start a new run`);
    }
    this.state.behaviorEvidence = await this.requireBehavior(ws, tree);
    if (this.state.requirements) this.state.requirements = withOperatorProof(this.state.requirements, tree);
    this.state.approval = { tree, diffSha256: fingerprint, round, at: new Date().toISOString() };
  }

  /**
   * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
   * Commit and delivery act only on the exact change that passed verification and review: after an interruption the workspace could have been edited by hand, so a mismatch is a terminal failure, not something to re-approve silently.
   */
  private async assertApproved(ws: Workspace, action: string): Promise<void> {
    const approval = this.state.approval;
    if (!approval) return;
    // FNXC:AutonomousRunApproval 2026-12-23-23:27: defense in depth behind resume invalidation; an approval in an earlier format is never compared, it is refused.
    if (!isCurrentApprovalFingerprint(approval.diffSha256)) throw new RunFailure(LEGACY_APPROVAL_REFUSAL(action));
    if (await diffFingerprint(ws) !== approval.diffSha256) {
      throw new RunFailure(`refusing to ${action}: the workspace no longer matches the change approved in ${approval.round ? `review round ${approval.round}` : "verification"}; start a new run`);
    }
  }

  private async review(ws: Workspace, verification: VerificationRecord | undefined, claim?: TradeoffClaim): Promise<ReviewVerdict> {
    // FNXC:AutonomousRunReview 2026-12-21-19:37: independent review of #33 (D4): fingerprint, diff and manifest come from one staging of the tree, so the reviewer is shown exactly the fingerprinted tree.
    const view = await reviewView(ws);
    this.reviewedFingerprint = view.fingerprint;
    const partition = partitionReviewDiff(view.diff, view.manifest);
    const diffForReview = partition.text;
    // Every parse of this round's answers (first verdict, format repair, evidence and finding re-checks) requires the same attestation.
    this.reviewMustInspect = partition.omitted;
    // FNXC:AutonomousRunReview 2026-12-23-07:59: an approval that reverses the latest same-diff rejection must carry explicit new evidence (operator directive after M1 run 51277139284).
    const currentDiff = await diffFingerprint(ws);
    const sameDiff = this.state.reviews.slice(this.state.reviewBase ?? 0).filter((r) => r.diffSha256 === currentDiff && r.criteria).at(-1);
    const unmetBefore = sameDiff ? (this.state.plan!.acceptanceCriteria ?? []).map((_, i) => i + 1).filter((id) => sameDiff.criteria!.find((c) => c.id === id)?.met !== true) : [];
    /*
     * FNXC:AutonomousRunDispute 2026-12-24-11:25:
     * After a dismissal the coder deliberately leaves the diff unchanged, so the next review sees the same diff the dismissed finding rejected, and the reversal guard asked the reviewer to justify approving it again.
     * A plain approval was malformed (one restate, then operator escalation), so a correct candidate could not be delivered after a binding ruling in its favour.
     * The binding adjudication is that justification for a criterion whose earlier "unmet" rested only on findings it dismissed: at least one blocking finding of that round cites the criterion, and every such finding was dismissed.
     * The reviewer must still mark the criterion met; a criterion unmet on any other grounds (an undisputed finding, or no finding at all) keeps the guard.
     */
    const settledByAdjudication = unmetBefore.filter((id) => {
      const grounds = (sameDiff?.findings ?? []).filter((f) => isBlocking(f) && f.criteria.includes(id));
      return grounds.length > 0 && grounds.every((f) => settledRuling(this.state.disputes, f)?.ruling.decision === "dismiss");
    });
    if (settledByAdjudication.length) await this.emit("reversal-settled-by-adjudication", `criteria ${settledByAdjudication.join(", ")} were unmet on this diff only through finding(s) a binding adjudication dismissed; approving them needs no further reversal`, "reviewer");
    const reversible = unmetBefore.filter((id) => !settledByAdjudication.includes(id));
    this.reviewReversal = sameDiff && reversible.length ? { round: sameDiff.round, criteria: reversible } : undefined;
    const testsText = verification
      ? `Command \`${verification.command}\` ${verification.passed ? "PASSED" : "FAILED"} (evidence: ${verification.evidenceKind ?? "legacy/unknown"}; executed tests: ${verification.testCountProven === true ? "confirmed" : "not established"}).\n${verification.outputTail.slice(-3000)}`
      : "No automated verification command exists for this repository; judge test adequacy yourself.";
    const lastDifferential = this.state.differentials?.at(-1);
    const differentialText = this.state.differential?.disabledReason
      ? `\n\nBehavioral differential checking was DISABLED: ${this.state.differential.disabledReason}`
      : lastDifferential ? `\n\n${lastDifferential.text}\nFull differential spec (judge whether its generators exercise the changed code and whether every permitted rule is narrow and required by the assignment):\n${formatDifferentialSpec(this.state.differential!.spec!)}` : "";
    const coverage = this.state.interfaceCoverage;
    const coverageText = coverage?.uncovered.length ? `\n\nSpecified endpoints with no exercising test in the candidate suite (controller text check of the test sources; probe each of them yourself, including negative requests): ${coverage.uncovered.join(", ")}` : "";
    const verificationText = `${testsText}${differentialText}${coverageText}`;
    const probe = (this.options.reviewMode ?? "probe") === "probe";
    // Probe layout: <root>/work is a disposable copy of the workspace; <root>/base an unmodified checkout of the base commit for differential checks.
    const probeRoot = probe ? await mkdtemp(join(tmpdir(), "fusion-review-")) : undefined;
    const probeDir = probeRoot ? join(probeRoot, "work") : undefined;
    let probeBase: string | undefined;
    if (probeRoot && probeDir) {
      await cp(ws.dir, probeDir, { recursive: true, verbatimSymlinks: true });
      // The reviewer inspects omitted and binary files in this copy, so it must hold the fingerprinted tree too; a change while it was copied fails closed.
      if (await workTreeFingerprint(ws, probeDir) !== view.fingerprint) {
        await rm(probeRoot, { recursive: true, force: true });
        throw new RunFailure("refusing to review: the workspace changed while the review copy was being made; start a new run");
      }
      if (this.state.baseSnapshot) probeBase = await snapshotBase(objectsDirOf(ws), ws.baseCommit, join(probeRoot, "base")).catch(() => undefined);
    }
    const systemPrompt = probe ? [REVIEWER_SYSTEM_PROMPT, PROBE_REVIEW_ADDENDUM, probeDir ? probeLocationNote(probeDir, probeBase) : "", probeBase ? baseReferenceNote(probeBase) : ""].filter(Boolean).join("\n") : REVIEWER_SYSTEM_PROMPT;
    // Frontend changes: start the app in the probe copy inside the sandboxed browser session, run the controller smoke pass and hand the reviewer a logged browser (browser-review.ts).
    const frontend = this.state.frontend;
    const browserActive = Boolean(frontend?.spec && !frontend.disabledReason);
    let browser: Awaited<ReturnType<typeof runBrowserReview>> | undefined;
    let reviewer: Awaited<ReturnType<typeof this.agent>> | undefined;
    let outcome: ReviewVerdict | undefined;
    // FNXC:AutonomousRunBrowserReview 2026-12-21-02:39: browser set-up and reviewer start-up sit inside the try so a failure (budget, provider) still stops the app server and browsers and removes the probe copy.
    try {
      browser = probeRoot && probeDir && browserActive
        ? await runBrowserReview({ frontend: frontend!, probeRoot, probeDir, runDir: this.runDir, runId: this.state.runId, round: this.state.reviews.length + 1, agentBrowser: this.options.agentBrowser, serverEnv: this.childEnv(), ...(this.runtime ? { runtime: this.runtime } : {}), emit: (type, message) => this.emit(type, message, "reviewer") })
        : undefined;
      reviewer = await this.agent("reviewer", systemPrompt, probeDir ?? ws.dir, probe ? "coding" : undefined, () => [...(probeBase ? [probeBase] : []), ...(browser?.reviewerMounts ?? [])], probeDir ? { candidateRoot: probeDir, candidateTree: view.fingerprint, referenceRoots: probeBase ? [probeBase] : [] } : undefined);
      const session = (this.state.reviewProbes?.length ?? 0) + 1;
      this.activeReview = { reviewer, entry: { session, round: this.state.reviews.length + 1, ...(this.reviewedFingerprint ? { candidateFingerprint: this.reviewedFingerprint } : {}), status: "started", at: new Date().toISOString(), probes: [] } };
      this.lastReviewSession = session;
      // Registered when the session opens, so every later checkpoint (and a decision recorded in it) refers to a session that is already in state.
      (this.state.reviewProbes ??= []).push(this.activeReview.entry);
      const prior = this.state.reviews.slice(this.state.reviewBase ?? 0).filter((r) => r.verdict === "revise").map((r) => ({ round: r.round, summary: r.summary, issues: r.issues }));
      const assessment = claim ? conflictAssessmentRequest(claim, this.state.plan!.acceptanceCriteria) : "";
      const browserText = browser ? browserReviewAddendumFor(browser, frontend!) : "";
      const legend = this.state.requirements?.length
        ? "\n\nStable requirement identities (reviewer criteria use the numeric review indices; OP criteria are operator-authorized, REQ criteria are planner-derived and require evidence, not model assertions alone):\n" +
          this.state.requirements.map(r => `${r.reviewIndex}. [${r.id}] ${r.source}: ${r.criterion}`).join("\n") + (probe && this.state.plan?.requirementInventory?.length ? `\n${PROBE_EVIDENCE_NOTE}` : "")
        : "";
      const priorChecks = await this.recheckPriorFindings(ws);
      const result = await this.turn(reviewer, `${reviewPrompt(this.state.task, this.state.plan!, diffForReview, verificationText, prior, this.reviewReversal)}${legend}${assessment}${browserText}${priorFindingNote(priorChecks.checks.map((c) => ({ ...c, summary: c.finding.summary, command: c.finding.reproduction })))}${settledFindingsNote(this.state.disputes)}${consistencyNote(this.state.reviews.slice(this.state.reviewBase ?? 0))}`);
      const parsedFirst = parseReview(result.text, this.state.plan!.acceptanceCriteria ?? [], this.state.reviews.length + 1, this.reviewMustInspect, this.reviewReversal);
      // Missing assessment rows in an otherwise structured approval are sent to criterion completion, not the generic malformed-review repair path.
      const onlyMissingAssessments = Boolean(parsedFirst.malformed?.length) && parsedFirst.malformed!.every((problem) => /^the verdict is "approve" but criteria [\d, ]+ are not assessed$/.test(problem));
      const first = onlyMissingAssessments ? { ...parsedFirst, malformed: undefined } : await this.repairMalformedReview(reviewer, parsedFirst);
      let verdict = first.escalationKind === "malformed" ? first : await this.completeReviewAssessments(reviewer, first, verificationText);
      if (!verdict.escalationKind) verdict = await this.reconcileRequirementJudgments(reviewer, verdict);
      if (verdict.escalationKind === "incomplete_assessment" || verdict.escalationKind === "malformed" || verdict.escalationKind === "inconsistent") verdict = await this.routeConfirmedFindings(ws, verdict);
      else verdict = await this.substantiateFindings(ws, reviewer, verdict);
      // FNXC:AutonomousRunReviewEvidence 2026-12-23-10:44: scoped to plans with a requirement inventory (the M1 traced-spec shape, same condition as REQUIREMENT_REVIEW_NOTE); state.requirements alone also holds the OP criteria of every operator-scoped run.
      // FNXC:AutonomousRunReview 2026-12-24-02:20: a round whose confirmed findings were routed out of an incomplete or malformed verdict cannot approve, and the fresh review of the repaired candidate applies the executed-evidence rule; asking for probe evidence here only spent a reviewer turn.
      const routedOnly = Boolean(verdict.malformedRepair || verdict.incompleteAssessment?.routedFindings.length || verdict.requirementConsistency?.routedFindings.length);
      // FNXC:AutonomousRunReview 2026-12-24-03:10: successor E1. An incomplete assessment that still escalates cannot approve either; live run 51481197233 spent a probe-evidence turn after its assessment had already escalated.
      // FNXC:AutonomousRunSpecFidelity 2026-12-24-20:25: an unresolved requirement contradiction (N1) cannot approve either.
      const cannotApprove = routedOnly || verdict.escalationKind === "malformed" || verdict.escalationKind === "incomplete_assessment" || verdict.escalationKind === "inconsistent";
      if (probe && this.state.plan?.requirementInventory?.length && !cannotApprove) verdict = await this.requireExecutedEvidence(reviewer, verdict);
      if (priorChecks.checks.length) verdict = await this.enforcePriorFindings(verdict, priorChecks);
      if (!browser) {
        /*
        FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
        The frontend criterion is fixed at planning time; a later round without a browser (a resume with --static-review) must not let frontend criteria pass on code reading alone.
        */
        if (browserActive && frontend!.criteria.length) {
          const unverified = frontend!.criteria.filter((id) => verdict.criteria.find((c) => c.id === id)?.met);
          if (unverified.length) {
            await this.emit("browser-evidence-missing", `criteria ${unverified.join(", ")} need browser evidence but this review round has no browser (static review); treated as unmet`, "reviewer");
            const issue = `Frontend criteria ${unverified.join(", ")} need browser evidence, which a static review cannot provide.`;
            verdict = { ...verdict, verdict: verdict.verdict === "approve" ? "revise" : verdict.verdict, ...clearUnsubstantiated(verdict), criteria: verdict.criteria.map((c) => (unverified.includes(c.id) ? { ...c, met: false } : c)), issues: [...verdict.issues, issue] };
          }
        }
        return outcome = verdict;
      }
      // Missing citations go back to the same reviewer once; the coder cannot act on them.
      const missing = browser.missingEvidence(verdict);
      if (missing.ids.length) {
        browser.noteEvidenceRequest(missing.ids);
        await this.emit("browser-evidence-requested", `criteria ${missing.ids.join(", ")} judged met without verified browser evidence; asking the reviewer to exercise them`, "reviewer");
        const retryGuard = this.reversalAfter(verdict);
        const retry = await this.turn(reviewer, `${evidenceRequest(missing.issues)}${reversalNote(retryGuard)}`);
        let parsed: ReturnType<typeof parseReview> | undefined;
        try {
          parsed = /```json|\{/.test(retry.text) ? parseReview(retry.text, this.state.plan!.acceptanceCriteria ?? [], 0, this.reviewMustInspect, retryGuard) : undefined;
          // A malformed evidence answer counts as no answer: the first verdict and its downgrades stand.
          if (parsed?.malformed?.length) parsed = undefined;
        } catch {
          parsed = undefined;
        }
        verdict = mergeEvidenceRetry(verdict, parsed, missing.ids);
      }
      // The controller enforces browser evidence: frontend criteria judged met without verified commands, or contradicted by the smoke pass, become unmet.
      const { verdict: enforced, record } = await browser.finish(verdict);
      (this.state.browserReviews ??= []).push(record);
      if (record.downgraded.length) await this.emit("browser-evidence-missing", `criteria ${record.downgraded.join(", ")} judged met without verified browser evidence; treated as unmet`, "reviewer");
      // Browser downgrades are controller-observed grounds, so they override an unsubstantiated-rejection escalation.
      return outcome = record.downgraded.length ? { ...enforced, ...clearUnsubstantiated(enforced) } : enforced;
    } finally {
      /*
      FNXC:AutonomousRunBrowser 2026-12-22-03:44:
      Always dispose the reviewer and stop both sandboxes, even if one cleanup
      rejects. A failed browser cleanup cannot leave an approving round.
      */
      this.captureReviewProbes(this.interrupted ? "interrupted" : outcome ? "completed" : "failed");
      this.activeReview = undefined;
      const cleanups = await Promise.allSettled([reviewer?.dispose(), browser?.stop()]);
      if (probeRoot) await rm(probeRoot, { recursive: true, force: true });
      const cleanup = cleanups.filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => r.reason instanceof Error ? r.reason.message : String(r.reason)).join("; ");
      if (cleanup) {
        await this.emit("browser-cleanup-failed", cleanup.slice(0, 500), "reviewer");
        /*
        FNXC:AutonomousRunBrowser 2026-12-22-10:12:
        A cleanup failure replaces a completed round's verdict (fail closed), but never an error already propagating: replacing a terminal RunFailure with this recoverable one would make an unrecoverable run resumable (Claude-2 PR #45 review).
        */
        // eslint-disable-next-line no-unsafe-finally
        if (outcome) throw new RunFailure(`browser review cleanup failed: ${cleanup.slice(0, 300)}`, "failed", true);
      }
    }
  }

  /**
   * FNXC:AutonomousRunReviewFindings 2026-12-21-09:16:
   * Fusion validates reproducible findings itself before treating them as grounds for rejection (see findings.ts).
   * Reproductions run against fresh copies of the candidate workspace, not the reviewer's probe copy, which the reviewer may have modified.
   * Refuted, incomplete or missing findings get one re-check turn in the same reviewer session; the second answer is final.
   * Grounds are forwarded as the next revision's issues. A rejection left without grounds, or with only operator-escalated judgments, becomes an escalation; the controller never turns a rejection into an approval.
   * Legacy verdicts without a "findings" field and trade-off verdicts pass through unchanged.
   *
   * FNXC:AutonomousRunReviewFindings 2026-12-21-09:41:
   * Independent review fixes: a judgment escalation wins over other grounds (fixing them cannot settle it); a rejection without findings gets the re-check and its free-text issues reach the operator; re-check ids are labelled `R<n>r-F<m>`.
   * Reviewer commands are untrusted: they run only in probe review mode, in a fresh workspace copy, with credential-named env vars blanked and a deadline re-read per command; exit 126/127 is "could not run", never confirmation.
   */
  /**
   * FNXC:AutonomousRunReview 2026-12-21-11:00:
   * Audit finding "malformed or contradictory reviewer responses": a verdict that is not usable (see parseReview) is never approved and never forwarded to the coder as issues it cannot act on.
   * If the answer held JSON, the same reviewer session is asked once to restate it consistently (no new review, no other model); a second unusable answer escalates to the operator.
   * An answer without any JSON object may be a refusal: it is escalated at once and never re-requested, so no retry is ever sent after a refusal.
   */
  private async repairMalformedReview(reviewer: RoleAgent, first: ReviewVerdict): Promise<ReviewVerdict> {
    if (!first.malformed?.length) return first;
    /*
    FNXC:AutonomousRunReview 2026-12-24-02:20:
    The findings of an unusable answer are kept (both answers, deduplicated), not acted on: review() hands them to routeConfirmedFindings, which routes only the ones the controller reproduces itself.
    Dropping them let a controller-reproducible defect inside a self-contradicting approval escalate unrepaired (successor audit, same failure class as live run 51481197233).
    */
    const kept = (v: ReviewVerdict) => {
      const all = [...(first.findings ?? []), ...(v === first ? [] : v.findings ?? [])];
      return all.filter((f, i) => all.findIndex((g) => g.summary === f.summary && (g.reproduction ?? "") === (f.reproduction ?? "")) === i);
    };
    const escalate = (v: ReviewVerdict, repaired: boolean): ReviewVerdict => ({
      ...v, verdict: "revise", issues: [], findings: kept(v).length ? kept(v) : undefined, escalationKind: "malformed",
      escalation: `the reviewer's answer is not a usable verdict${repaired ? " after one format repair request" : " and contains no JSON, so it was not re-requested"}: ${v.malformed!.join("; ")}`,
    });
    if (first.noVerdictJson) {
      await this.emit("review-malformed", `no JSON verdict in the reviewer's answer; escalating without re-requesting it`, "reviewer");
      return escalate(first, false);
    }
    await this.emit("review-malformed", `${first.malformed.join("; ")}; asking the reviewer once to restate its verdict`, "reviewer");
    const retry = await this.turn(reviewer, malformedReviewRequest(first.malformed));
    const second = parseReview(retry.text, this.state.plan!.acceptanceCriteria ?? [], this.state.reviews.length + 1, this.reviewMustInspect, this.reviewReversal);
    if (!second.malformed?.length) return second;
    await this.emit("review-malformed", `still not a usable verdict: ${second.malformed.join("; ")}; escalating to the operator`, "reviewer");
    return escalate(second, true);
  }

  /**
   * Missing or irrelevant assessments get two targeted reviewer turns; they never become coder repair instructions by themselves.
   *
   * FNXC:AutonomousRunReview 2026-12-23-22:59:
   * A complete initial matrix is the final verdict: no completion turn is spent (assessmentEvidenceGap decides what is incomplete).
   * The verdict's findings shape is preserved: a legacy free-text verdict (no "findings" field) stays legacy unless a completion answer itself returned findings.
   * Turning an absent field into an empty array made substantiateFindings treat every legacy rejection as an unexplained structured one, spend a re-check turn and escalate instead of forwarding the reviewer's issues to the coder (hosted runs 51439534319 and 51444374564).
   */
  private async completeReviewAssessments(reviewer: RoleAgent, initial: ReviewVerdict, verification: string): Promise<ReviewVerdict> {
    const criteria = this.state.plan!.acceptanceCriteria ?? [];
    const assessmentMap = new Map(initial.criteria.map((entry) => [entry.id, entry]));
    const findings = [...(initial.findings ?? [])];
    let structuredFindings = initial.findings !== undefined;
    const gapsNow = () => reviewAssessmentGapReasons(criteria, [...assessmentMap.values()], reviewer.executedCommands?.() ?? [], this.reviewedFingerprint ?? "");
    let missing = gapsNow().map((g) => g.criterion);
    await this.recordReviewDecisions("initial", this.assessmentDecisions(criteria.map((_, i) => i + 1), assessmentMap, reviewer.executedCommands?.() ?? []));
    // A complete initial matrix is already the final verdict: no completion turn is spent.
    if (!missing.length) return initial;
    /*
    FNXC:AutonomousRunReviewConvergence 2026-12-25-03:24:
    Live run 51713246416 (DealSpec#23 8054485216): the first completion turn closed every gap (the controller recorded all criteria supported), yet the controller then demanded a restated complete final verdict that preserved every prior assessment exactly, spent two more turns (context 107k -> 171k tokens) and escalated; the explicit "revise" and two confirmed findings never reached the coder.
    The reviewer now assesses only what is missing, and the controller assembles the final verdict deterministically from the recorded matrix: "approve" only when the reviewer's last explicit verdict approves, every criterion is assessed met with supported evidence and no blocking finding stands; otherwise "revise".
    Approval stays an explicit reviewer decision over an explicitly assessed matrix; nothing the reviewer did not assess is assumed, and assessments already recorded are kept by the controller instead of being restated (a completion answer cannot silently reverse them).
    Supersedes the D3 final-verdict turn (2026-12-24-03:00): that turn existed only to obtain a restatement the controller can compute.
    */
    // The reviewer's own word, not parseReview's fail-closed reading of a partial matrix; a later answer's word replaces it, and an answer that states none cannot approve.
    let reviewerVerdict: ReviewVerdict["verdict"] = initial.verdict === "tradeoff" ? "tradeoff" : explicitReviewerVerdict(initial.raw ?? "") ?? initial.verdict;
    /*
    FNXC:AutonomousRunReviewConvergence 2026-12-25-21:10:
    LV10-2 (live run 51752158510, round 4): criterion 6 stayed a gap through both completion turns with the same reason and the same evidence; the second turn repeated the first request and got the same answer.
    A completion answer that leaves a requested gap exactly as it was (same controller reason, same evidence) is no progress. The controller does not stop there (live run 51481197233 closed its gap on the second turn after an unchanged first answer), but the second request names the repetition, so the turn is not a repeat of the first; the two-turn bound and the gaps-block-approval rule are unchanged.
    */
    const gapState = (ids: readonly number[], evidenceOf: (id: number) => string | undefined) => {
      const reasons = new Map(gapsNow().map((g) => [g.criterion, g.reason] as const));
      return ids.map((id) => `${id}|${reasons.get(id) ?? ""}|${(evidenceOf(id) ?? "").trim()}`).join("\n");
    };
    const previousEvidence = new Map(missing.map((id) => [id, assessmentMap.get(id)?.evidence] as const));
    let repeated: number[] = [];
    for (let attempt = 0; attempt < 2 && missing.length; attempt++) {
      await this.emit("review-assessment-incomplete", `criteria ${missing.join(", ")} lack an explicit criterion-specific assessment; asking for targeted completion ${attempt + 1}/2`, "reviewer");
      const preserved = [...assessmentMap.values()].filter((entry) => !missing.includes(entry.id));
      const reasons = new Map(gapsNow().map((g) => [g.criterion, repeated.includes(g.criterion) ? `${g.reason} (your previous answer left this unchanged with the same evidence; repeating it cannot settle the criterion)` : g.reason] as const));
      const response = await this.turn(reviewer, completeReviewAssessmentPrompt(criteria, missing, this.state.plan!.files, verification, preserved, reasons));
      const commands = reviewer.executedCommands?.() ?? [];
      // FNXC:AutonomousRunReview 2026-12-24-03:20: completion findings carry the round number (`R<round>c<turn>-F<n>`), like re-check ids (`R<round>r-F<n>`), so records and D2's prior-finding checks can tell rounds apart (acceptance observation O1, DealSpec#23 comment 8028591735).
      const parsed = parseReview(response.text, criteria, `${this.state.reviews.length + 1}c${attempt + 1}`, this.reviewMustInspect);
      const parsedById = new Map(parsed.criteria.map((entry) => [entry.id, entry]));
      // Only the requested criteria are taken from the answer, each only with evidence the shared rule accepts.
      for (const id of missing) {
        const assessment = parsedById.get(id);
        if (assessment && !assessmentEvidenceGap(criteria[id - 1]!, assessment, commands, this.reviewedFingerprint ?? "")) assessmentMap.set(id, assessment);
      }
      if (reviewerVerdict !== "tradeoff") reviewerVerdict = explicitReviewerVerdict(response.text) ?? "revise";
      if (parsed.findings !== undefined) structuredFindings = true;
      // FNXC:AutonomousRunReview 2026-12-24-01:40: a completion answer that restates an earlier finding (same summary and reproduction under its own completion id) is the same defect; keeping both would hand the coder duplicate repair instructions.
      for (const finding of parsed.findings ?? []) if (!findings.some((existing) => (existing.id === finding.id || (existing.reproduction ?? "") === (finding.reproduction ?? "")) && existing.summary === finding.summary)) findings.push(finding);
      const asked = missing;
      missing = gapsNow().map((g) => g.criterion);
      // A returned assessment the rule rejected is reported with its own reason; an asked criterion with no usable answer keeps the reason of the assessment it still has.
      const answered = this.assessmentDecisions(asked, parsedById, commands);
      const standing = this.assessmentDecisions(criteria.map((_, i) => i + 1), assessmentMap, commands);
      await this.recordReviewDecisions(`completion-${attempt + 1}` as ReviewDecisionLogEntry["pass"], standing.map((d) => {
        const i = asked.indexOf(d.criterion);
        if (i < 0) return d;
        return { ...(missing.includes(d.criterion) && answered[i]!.decision === "gap" && parsedById.has(d.criterion) ? answered[i]! : d), asked: true };
      }));
      const evidenceNow = (id: number) => parsedById.get(id)?.evidence ?? assessmentMap.get(id)?.evidence;
      repeated = missing.filter((id) => asked.includes(id) && gapState([id], evidenceNow) === gapState([id], (x) => previousEvidence.get(x)));
      if (repeated.length && attempt < 1) await this.emit("review-completion-no-progress", `criteria ${repeated.join(", ")} came back with the same evidence and the same gap; the next request says so`, "reviewer");
      for (const id of missing) previousEvidence.set(id, evidenceNow(id));
    }
    const matrix = criteria.map((_, index) => assessmentMap.get(index + 1)).filter((entry): entry is CriterionResult => Boolean(entry));
    if (missing.length) {
      const gaps = gapsNow();
      const issues = initial.issues.filter((issue) => !missing.some((id) => new RegExp(`criterion ${id} (?:was not assessed|not met)`, "i").test(issue)));
      /*
      FNXC:AutonomousRunReview 2026-12-24-01:40:
      The incomplete assessment is the round's provisional disposition, not yet an escalation decision: review() still validates the findings and routes controller-confirmed defects to the coder (routeConfirmedFindings).
      The event names each unresolved criterion with the controller's reason (acceptance finding 3: reconstruct the gap decision without the transcript).
      */
      await this.emit("review-assessment-escalated", `criteria ${missing.join(", ")} remained unassessed (${gaps.map((g) => `${g.criterion}: ${g.reason}`).join("; ")}) after two targeted completion turns; approval is blocked`, "reviewer");
      // Unresolved criteria are preserved explicitly as unmet (an absent row would read as "not assessed" in one place and be skipped in another).
      const gapIds = new Set(gaps.map((g) => g.criterion));
      const preservedCriteria = criteria.map((_, index) => {
        const entry = assessmentMap.get(index + 1);
        if (!gapIds.has(index + 1)) return entry;
        return { ...(entry ?? { id: index + 1, evidence: "" }), met: false, evidence: `${entry?.evidence ? `${entry.evidence} ` : ""}[controller: assessment incomplete]` };
      }).filter((entry): entry is CriterionResult => Boolean(entry));
      return {
        ...initial, criteria: preservedCriteria, findings: structuredFindings ? findings : undefined,
        verdict: "revise", issues, escalationKind: "incomplete_assessment",
        escalation: `the reviewer did not provide a usable, criterion-specific assessment for ${missing.join(", ")} after two targeted completion turns`,
        incompleteAssessment: { gaps, noFinalVerdict: false, routedFindings: [] },
      };
    }
    const approves = reviewerVerdict === "approve" && matrix.every((c) => c.met) && !findings.some(isBlocking);
    await this.emit("review-verdict-assembled", `every criterion is assessed; the controller assembled the final verdict "${reviewerVerdict === "tradeoff" ? "tradeoff" : approves ? "approve" : "revise"}" from the recorded matrix (reviewer's explicit verdict: ${reviewerVerdict})`, "reviewer");
    const verdict = reviewerVerdict === "tradeoff" ? "tradeoff" : approves ? "approve" : "revise";
    return { ...initial, verdict, issues: approves ? [] : initial.issues, criteria: matrix, findings: structuredFindings ? findings : undefined, malformed: undefined };
  }


  /**
   * FNXC:AutonomousRunReview 2026-12-24-02:35:
   * Successor audit D2 (DealSpec#23): a later round's approval was accepted while the reproduction of an earlier controller-confirmed defect still failed on the repaired candidate; in a spec-only run no operator oracle catches that before delivery.
   * Before each review after the first, the controller re-runs every earlier confirmed reproduction of this review session (latest round per reproduction) on a fresh copy of the current candidate and tells the reviewer which still fail.
   * Re-running is controller evidence about this exact candidate, never reuse of an earlier candidate's evidence; static review executes nothing, so every check is "unverified" there and nothing is enforced.
   *
   * FNXC:AutonomousRunDispute 2026-12-24-11:13:
   * A finding a binding adjudication dismissed is excluded: its reproduction still fails on a correct candidate by construction (the check, not the candidate, was wrong), so re-running it would turn a settled finding back into grounds and relitigate the ruling.
   * A failed reproduction shows the candidate fails that check, not that the check is a requirement; only the adjudication decides the latter. Upheld findings stay in the re-check: the coder must correct them.
   */
  private async recheckPriorFindings(ws: Workspace): Promise<{ checks: Array<PriorFindingCheck & { finding: ReviewFinding; upheld: boolean }> }> {
    const earlier = this.state.reviews.slice(this.state.reviewBase ?? 0).flatMap((r) => (r.findings ?? []).filter((f) => isBlocking(f) && f.kind === "reproducible" && f.reproduction && f.validation?.status === "confirmed" && settledRuling(this.state.disputes, f)?.ruling.decision !== "dismiss").map((f) => ({ round: r.round, finding: f })));
    const latest = earlier.filter((e, i) => !earlier.slice(i + 1).some((later) => later.finding.reproduction === e.finding.reproduction));
    if (!latest.length) return { checks: [] };
    const rerun = await validateFindings(latest.map((e) => e.finding), { workspaceDir: ws.dir, timeoutMs: () => this.clampToDeadline(60_000), execute: (this.options.reviewMode ?? "probe") === "probe", env: this.childEnv(),
      sandbox: this.sandbox, hide: [this.runDir], readOnly: this.state.pythonEnv ? [this.state.pythonEnv] : [], ...(this.runtime ? { runtime: this.runtime } : {}) });
    // The ruling is looked up by the earlier finding itself: the re-run replaces its validation, and a settlement identity that includes the failure signature would no longer match an upheld finding whose output changed.
    const checks = rerun.map((finding, i) => ({ id: finding.id, round: latest[i]!.round, finding, upheld: settledRuling(this.state.disputes, latest[i]!.finding)?.ruling.decision === "uphold", status: (finding.validation?.status === "confirmed" ? "still_failing" : finding.validation?.status === "not_reproduced" ? "resolved" : "unverified") as PriorFindingCheck["status"] }));
    const failing = checks.filter((c) => c.status === "still_failing");
    await this.emit("prior-findings-recheck", `${failing.length} of ${checks.length} earlier confirmed reproduction(s) still fail on this candidate${failing.length ? `: ${failing.map((c) => c.id).join(", ")}` : ""}`, "reviewer");
    return { checks };
  }

  /**
   * FNXC:AutonomousRunReview 2026-12-24-02:35:
   * An approval contradicted by a still-failing earlier reproduction is a revision (D2-R, below: a reviewer reversal no longer withdraws it; a wrong finding is disputed through binding adjudication).
   * The round is a revision whose grounds are those controller-confirmed defects, and a rejection that had no other substantiated grounds (or an incomplete or malformed one) is routed to the coder instead of escalating; an operator judgment escalation still stands.
   * Every outcome records the checks on the round (priorFindingChecks), and repeated failure is bounded by the existing round limit and stagnation rules.
   */
  private async enforcePriorFindings(verdict: ReviewVerdict, prior: { checks: Array<PriorFindingCheck & { finding: ReviewFinding; upheld: boolean }> }): Promise<ReviewVerdict> {
    const record = prior.checks.map(({ id, round, status }) => ({ id, round, status }));
    const failing = prior.checks.filter((c) => c.status === "still_failing").map((c) => c.finding);
    /*
    FNXC:AutonomousRunReview 2026-12-24-20:36:
    A ruling that upheld a finding binds until the controller observes the correction. After N4 a re-check that cannot run as evidence is "unverified" rather than falsely confirmed; such an upheld finding must not let an approval through.
    The coder cannot change whether a check is verifiable, so the round is not a revision: it escalates to the operator (Claude 2's N4 review question, DealSpec#23 8045297838).
    */
    const unverifiedUpheld = prior.checks.filter((c) => c.status === "unverified" && c.upheld).map((c) => c.finding);
    const binding = prior.checks.filter((c) => c.status === "still_failing" && c.upheld).map((c) => c.finding);
    if (verdict.verdict === "approve" && unverifiedUpheld.length && !binding.length) {
      const held = [...new Set(unverifiedUpheld.flatMap((f) => f.criteria))];
      await this.emit("prior-findings-unverifiable", `the approval contradicts ${unverifiedUpheld.map((f) => f.id).join(", ")}, upheld by binding adjudication, whose re-check could not run as evidence on this candidate; escalating instead of approving`, "reviewer");
      return {
        ...verdict, verdict: "revise", issues: [], criteria: verdict.criteria.map((c) => (held.includes(c.id) ? { ...c, met: false } : c)), priorFindingChecks: record, escalationKind: "judgment",
        escalation: `finding(s) ${unverifiedUpheld.map((f) => f.id).join(", ")} were upheld by binding adjudication and their correction could not be verified on this candidate (the controller's re-check did not run as evidence); the operator decides`,
      };
    }
    if (!failing.length) return { ...verdict, priorFindingChecks: record };
    const affected = [...new Set(failing.flatMap((f) => f.criteria))].sort((a, b) => a - b);
    const grounds = failing.map((f) => `Still unresolved after the repair (earlier confirmed finding, reproduction re-run by the controller on this candidate):\n${formatFindingIssue(f)}`);
    /*
    FNXC:AutonomousRunReview 2026-12-24-11:29:
    Operator directive: neither the original reviewer nor the coder may reopen a binding adjudication. A finding the adjudicator upheld cannot be withdrawn by a reviewer reversal while its controller re-run still fails; only the re-run passing resolves it.
    */
    /*
    FNXC:AutonomousRunReview 2026-12-24-21:41:
    Acceptance defect D2-R (DealSpec#23 8046586483): an approval carrying a "reversals" entry for every affected criterion withdrew a still-failing controller-confirmed finding on the reviewer's word, although the controller's own re-run on the approved tree contradicted it; parseReview checks only the evidence length.
    A reviewer reversal no longer withdraws a finding whose controller re-run still fails, and no re-check turn is spent asking for one. The approval becomes a revision whose grounds are those findings, carried on the round so the coder can dispute them.
    A genuinely wrong earlier finding stays withdrawable through the single binding adjudication (disputes.ts): the coder disputes it with the task's own words and the reviewer's stated reason as evidence; a dismissal retires it and the re-check skips it. A repair whose re-runs pass still approves without an extra turn.
    */
    if (verdict.verdict === "approve") {
      const reasons = new Map((verdict.reversals ?? []).map((r) => [r.criterion, r.evidence]));
      const withReasons = failing.map((f, i) => {
        const stated = f.criteria.map((id) => reasons.get(id)).filter((e): e is string => Boolean(e));
        return stated.length && !binding.includes(f) ? `${grounds[i]}\nThe reviewer considers this finding wrong: ${stated.join(" | ")}. A reviewer's withdrawal does not override the controller's re-run; if the task does not require what the finding expects, dispute it.` : grounds[i]!;
      });
      if (binding.length) await this.emit("prior-findings-binding", `the approval contradicts ${binding.map((f) => f.id).join(", ")}, upheld by binding adjudication and still failing on this candidate; the round is a revision`, "reviewer");
      const open = failing.filter((f) => !binding.includes(f));
      if (open.length) await this.emit("prior-findings-contradicted", `the approval contradicts ${open.length} still-failing earlier reproduction(s) (${open.map((f) => f.id).join(", ")})${reasons.size ? "; a reviewer reversal does not withdraw a finding the controller's re-run still confirms" : ""}; the round is a revision`, "reviewer");
      const carried = failing.filter((f) => !(verdict.findings ?? []).some((g) => g.id === f.id));
      return {
        ...verdict, verdict: "revise", ...clearUnsubstantiated(verdict), criteria: verdict.criteria.map((c) => (affected.includes(c.id) ? { ...c, met: false } : c)),
        issues: withReasons, findings: [...(verdict.findings ?? []), ...carried], priorFindingChecks: record,
      };
    }
    if (verdict.verdict !== "revise") return { ...verdict, priorFindingChecks: record };
    // A revision keeps its own grounds and gains the still-failing defects it did not restate (same reproduction), so a forgotten defect is not dropped.
    const restated = new Set((verdict.findings ?? []).filter((f) => f.validation?.status === "confirmed").map((f) => f.reproduction));
    const added = grounds.filter((_, i) => !restated.has(failing[i]!.reproduction));
    const reroute = verdict.escalationKind === "unsubstantiated" || verdict.escalationKind === "incomplete_assessment" || verdict.escalationKind === "malformed";
    const carried = failing.filter((f) => !restated.has(f.reproduction) && !(verdict.findings ?? []).some((g) => g.id === f.id));
    return {
      ...verdict, ...(reroute ? { escalation: undefined, escalationKind: undefined } : {}),
      criteria: verdict.criteria.map((c) => (affected.includes(c.id) ? { ...c, met: false } : c)),
      issues: [...verdict.issues, ...added], ...(carried.length || verdict.findings ? { findings: [...(verdict.findings ?? []), ...carried] } : {}), priorFindingChecks: record,
    };
  }

  /**
   * FNXC:AutonomousRunDispute 2026-12-24-11:01:
   * A finding an adjudication dismissed is retired, whatever label or reproduction it is re-raised with; it is never a ground again.
   * Applied on every path that turns reviewer findings into coder work: ordinary substantiation and the incomplete-assessment repair (the live N2 run reached the coder through the latter).
   */
  private async retireDismissed(findings: ReviewFinding[]): Promise<ReviewFinding[]> {
    const retired = findings.filter((f) => settledRuling(this.state.disputes, f)?.ruling.decision === "dismiss");
    if (retired.length) await this.emit("finding-retired", `${retired.map((f) => f.id).join(", ")} repeat finding(s) an adjudication dismissed; retired`, "reviewer");
    return retired.length ? findings.filter((f) => !retired.includes(f)) : findings;
  }

  /**
   * FNXC:AutonomousRunReview 2026-12-24-01:40:
   * Operator directive after live run 51481197233 (csvstats; DealSpec#23 comments 8016220330 and 8016311120): incomplete assessment must block approval, but must not block correction of independently validated defects.
   * In that run the reviewer's correct, reproducible finding (header-only text output printed `mean: None`) was escalated unvalidated because one unrelated criterion stayed incomplete after two completion turns.
   * The findings of an incomplete round are now validated by the controller exactly as in substantiateFindings, without another reviewer turn.
   * Only blocking reproducible findings the controller itself confirmed (reproduction exits non-zero on a fresh candidate copy, no field problems, not operator-escalated) are routed to the coder; unverified, refuted, malformed and judgment findings never drive a repair from an incomplete round.
   * The unresolved criteria stay explicitly unmet (completeReviewAssessments) and are recorded with the controller's reason, so this round cannot approve and the next round must assess them afresh.
   * With no confirmed finding the round escalates as before.
   *
   * FNXC:AutonomousRunReview 2026-12-24-02:20:
   * The same rule covers a verdict that stayed malformed after its one restate (for example an approval reporting a blocking finding, twice): a controller-confirmed defect is routed (recorded as malformedRepair), anything else escalates; an answer with no JSON at all carries no findings and escalates unchanged.
   * The repair re-enters the ordinary loop: controller verification and a new reviewer session on the repaired tree (probe evidence is bound to that session and tree), within the existing round limit, grace rule and stagnation detection, so incomplete rounds cannot cycle without bound.
   */
  /**
   * FNXC:AutonomousRunSpecFidelity 2026-12-24-20:25:
   * Round 6 N1: one verdict that marks the same inventory requirement met under one criterion and unmet under another contradicts itself (spec-fidelity.ts).
   * The same reviewer gets one reconciliation turn with the verbatim requirement text; a consistent restated verdict, or a distinction naming the differing condition, resolves it.
   * Anything else leaves the conflicting criteria unmet with escalationKind "inconsistent": the round cannot approve, and only controller-confirmed findings outside the conflict reach the coder (routeConfirmedFindings).
   */
  private async reconcileRequirementJudgments(reviewer: RoleAgent, verdict: ReviewVerdict): Promise<ReviewVerdict> {
    const inventory = this.state.plan?.requirementInventory;
    if (!inventory?.length || verdict.verdict === "tradeoff") return verdict;
    const criteria = this.state.plan!.acceptanceCriteria ?? [];
    const conflicts = requirementConflicts(verdict.criteria);
    if (!conflicts.length) return verdict;
    const offered = parseDistinctions(extractJson(verdict.raw)?.distinctions);
    const open = conflicts.filter((c) => !isDistinguished(c, offered));
    if (!open.length) {
      await this.emit("review-consistency", `requirement(s) ${conflicts.map((c) => c.requirement).join(", ")} judged differently under different criteria, each with a stated distinguishing condition`, "reviewer");
      return { ...verdict, requirementConsistency: { conflicts, restated: false, distinctions: offered, unresolved: [], settled: settledJudgements(conflicts, verdict.criteria, offered), routedFindings: [] } };
    }
    await this.emit("review-inconsistent", `requirement(s) ${open.map((c) => `${c.requirement} (met under ${c.met.join(", ")}, unmet under ${c.unmet.join(", ")})`).join("; ")}; asking the reviewer once to reconcile`, "reviewer");
    const guard = this.reversalAfter(verdict);
    const retry = await this.turn(reviewer, `${reconciliationRequest(open, criteria, inventory)}${reversalNote(guard)}`);
    let restated: ReviewVerdict | undefined;
    try {
      restated = /```json|\{/.test(retry.text) ? parseReview(retry.text, criteria, `${this.state.reviews.length + 1}k`, this.reviewMustInspect, guard) : undefined;
    } catch {
      restated = undefined;
    }
    // Only a complete, usable restatement replaces the verdict; anything else keeps the first answer and its contradiction.
    if (restated && (restated.malformed?.length || restated.verdict === "tradeoff" || criteria.some((_, i) => !restated!.criteria.some((c) => c.id === i + 1)))) restated = undefined;
    const final = restated ?? verdict;
    const distinctions = [...offered, ...(restated ? parseDistinctions(extractJson(retry.text)?.distinctions) : [])];
    const unresolved = requirementConflicts(final.criteria).filter((c) => !isDistinguished(c, distinctions));
    const record = { conflicts, restated: Boolean(restated), distinctions, unresolved, settled: settledJudgements(conflicts, final.criteria, distinctions), routedFindings: [] as string[] };
    if (!unresolved.length) {
      await this.emit("review-consistency", `requirement judgements reconciled${restated ? " in the restated verdict" : ""}${distinctions.length ? `; distinctions: ${distinctions.map((d) => d.requirement).join(", ")}` : ""}`, "reviewer");
      return { ...final, requirementConsistency: record };
    }
    const contested = contestedCriteria(unresolved);
    await this.emit("review-inconsistent", `requirement(s) ${unresolved.map((c) => c.requirement).join(", ")} still judged both met and unmet after one reconciliation request; criteria ${[...contested].join(", ")} are treated as unmet and the round cannot approve`, "reviewer");
    return {
      ...final, verdict: "revise", issues: [], requirementConsistency: record, escalationKind: "inconsistent",
      criteria: final.criteria.map((c) => (contested.has(c.id) ? { ...c, met: false } : c)),
      escalation: `the reviewer judged requirement(s) ${unresolved.map((c) => `${c.requirement} met under criteria ${c.met.join(", ")} and unmet under criteria ${c.unmet.join(", ")}`).join("; ")} in the same verdict, after one reconciliation request and with no stated distinguishing condition`,
    };
  }

  private async routeConfirmedFindings(ws: Workspace, verdict: ReviewVerdict): Promise<ReviewVerdict> {
    if (!verdict.findings?.length) return verdict;
    const validated = await validateFindings(verdict.findings, { workspaceDir: ws.dir, timeoutMs: () => this.clampToDeadline(60_000), execute: (this.options.reviewMode ?? "probe") === "probe", env: this.childEnv(),
      sandbox: this.sandbox, hide: [this.runDir], readOnly: this.state.pythonEnv ? [this.state.pythonEnv] : [], ...(this.runtime ? { runtime: this.runtime } : {}) });
    const findings = this.withNormativeBasis(await this.retireDismissed(validated));
    /*
    FNXC:AutonomousRunSpecFidelity 2026-12-24-20:25:
    A finding on a criterion whose requirement judgement contradicts itself rests on that contradiction (N1: the finding behind criterion 4 demanded what no requirement text states), so it is not routed even when its reproduction fails; independently confirmed findings elsewhere still are.
    */
    const contested = contestedCriteria(verdict.requirementConsistency?.unresolved ?? requirementConflicts(verdict.criteria));
    /*
    FNXC:AutonomousRunReviewConvergence 2026-12-25-03:25:
    L4 (live run 51713246416, DealSpec#23 8054485216): a two-clause requirement cited by a met and an unmet criterion made those criteria contested, so both controller-confirmed findings were withheld and the round escalated with no corrective coding.
    A confirmed finding on a contested criterion now reaches the coder like any other: its criteria stay unmet (no approval), and its normative label (withNormativeBasis, L3) tells the coder to dispute it if the verbatim requirement text does not demand it, which the single binding adjudication then decides. Withholding it left only an escalation.
    */
    /*
    FNXC:AutonomousRunReviewConvergence 2026-12-25-06:15:
    Successor-9 regression R9-N1 (DealSpec#23 8058100372, frozen aq1b-v4 N1x): routing every confirmed finding on a contested criterion also routed the finding behind a contradiction the reviewer insisted on after the reconciliation request, every round, until the run stalled.
    The exception is narrow and rests only on the controller's own consistency check: a finding is withheld when one of its criteria belongs to a requirement contradiction that check still holds unresolved after the reviewer restated its verdict (insisted). A contradiction no consistency check examined, one the reconciliation answer did not restate, or one resolved by a stated distinction withholds nothing.
    */
    const consistency = verdict.requirementConsistency;
    const insisted = consistency?.restated ? contestedCriteria(consistency.unresolved) : new Set<number>();
    const reproduced = findings.filter((f) => isBlocking(f) && f.kind === "reproducible" && !f.escalate && !f.problems.length && f.validation?.status === "confirmed" && !f.validation.meaningless && !f.validation.unrunnable);
    const confirmed = reproduced.filter((f) => !f.criteria.some((id) => insisted.has(id)));
    const withheld = reproduced.filter((f) => !confirmed.includes(f)).map((f) => f.id);
    if (withheld.length) await this.emit("review-inconsistent-withheld", `not routing controller-confirmed finding(s) ${withheld.join(", ")}: they rest on requirement judgement(s) ${consistency!.unresolved.map((c) => c.requirement).join(", ")} the reviewer still holds both met and unmet after the reconciliation request, with no stated distinguishing condition`, "reviewer");
    const counts = findings.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.validation!.status]: (acc[f.validation!.status] ?? 0) + 1 }), {});
    await this.emit("findings", `${findings.length} finding(s): ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}`, "reviewer");
    const consistencyRecord = consistency && withheld.length ? { requirementConsistency: { ...consistency, withheldFindings: withheld } } : {};
    if (!confirmed.length) return { ...verdict, findings, ...consistencyRecord };
    const routed = confirmed.map((f) => f.id);
    const affected = new Set(confirmed.flatMap((f) => f.criteria));
    const base = { ...verdict, findings, verdict: "revise" as const, escalation: undefined, escalationKind: undefined, issues: confirmed.map(formatFindingIssue) };
    if (verdict.escalationKind === "inconsistent") {
      await this.emit("review-inconsistent-repair", `routing ${confirmed.length} controller-confirmed finding(s) ${routed.join(", ")} to the coder (disputable against the verbatim requirement text); criteria ${[...contested].join(", ")} stay unmet and approval waits for a fresh review of the repaired candidate`, "reviewer");
      return { ...base, criteria: verdict.criteria.map((c) => (affected.has(c.id) ? { ...c, met: false } : c)), requirementConsistency: { ...verdict.requirementConsistency!, routedFindings: routed, ...(withheld.length ? { withheldFindings: withheld } : {}) } };
    }
    if (verdict.escalationKind === "malformed") {
      // The unusable answer's criterion judgements are not trusted beyond what the confirmed findings show: their criteria are unmet, and nothing in this round can approve.
      await this.emit("review-malformed-repair", `routing ${confirmed.length} controller-confirmed finding(s) ${routed.join(", ")} from an unusable reviewer answer to the coder; approval waits for a fresh review of the repaired candidate`, "reviewer");
      return { ...base, criteria: verdict.criteria.map((c) => (affected.has(c.id) ? { ...c, met: false } : c)), malformedRepair: { problems: verdict.malformed ?? [], routedFindings: routed } };
    }
    const incomplete = verdict.incompleteAssessment ?? { gaps: [], noFinalVerdict: true, routedFindings: [] };
    const unresolved = new Set(incomplete.gaps.map((g) => g.criterion));
    await this.emit("review-incomplete-repair", `routing ${confirmed.length} controller-confirmed finding(s) ${routed.join(", ")} to the coder; ${unresolved.size ? `criteria ${[...unresolved].join(", ")} stay unresolved (treated as unmet)` : "no complete final verdict was given"}, so approval waits for a fresh review of the repaired candidate`, "reviewer");
    return { ...base, incompleteAssessment: { ...incomplete, routedFindings: routed } };
  }

  /**
   * FNXC:AutonomousRunReview 2026-12-23-08:11:
   * Guard for a same-round second answer (findings re-check or browser evidence retry): the criteria the answer before it judged unmet join any same-diff guard, so a revise-to-approve flip inside a round needs explicit evidence too (Claude-2 review of 78e19ad8, run 51277139284 round 3).
   */
  private reversalAfter(before: ReviewVerdict): ReversalGuard | undefined {
    if (before.verdict === "approve") return this.reviewReversal;
    const unmet = (this.state.plan!.acceptanceCriteria ?? []).map((_, i) => i + 1).filter((id) => before.criteria.find((c) => c.id === id)?.met !== true);
    if (!unmet.length) return this.reviewReversal;
    const prior = this.reviewReversal;
    return { ...(prior ? { round: prior.round } : {}), criteria: [...new Set([...(prior?.criteria ?? []), ...unmet])].sort((a, b) => a - b), firstAnswer: true };
  }

  private async substantiateFindings(ws: Workspace, reviewer: RoleAgent, first: ReviewVerdict): Promise<ReviewVerdict> {
    if (!first.findings || first.verdict === "tradeoff") return first;
    const criteria = this.state.plan!.acceptanceCriteria ?? [];
    const round = this.state.reviews.length + 1;
    const unmetOf = (v: ReviewVerdict) => criteria.map((_, i) => i + 1).filter((id) => v.criteria.find((c) => c.id === id)?.met !== true);
    const check = async (v: ReviewVerdict) => {
      // The deadline is re-read before every reproduction; --static-review never executes reviewer commands.
      const findings = await validateFindings(v.findings ?? [], { workspaceDir: ws.dir, timeoutMs: () => this.clampToDeadline(60_000), execute: (this.options.reviewMode ?? "probe") === "probe", env: this.childEnv(),
        sandbox: this.sandbox, hide: [this.runDir], readOnly: this.state.pythonEnv ? [this.state.pythonEnv] : [], ...(this.runtime ? { runtime: this.runtime } : {}) });
      const kept = this.withNormativeBasis(await this.retireDismissed(findings));
      return { verdict: { ...v, findings: kept }, assessment: assessFindings(kept, unmetOf(v)) };
    };
    let { verdict, assessment } = await check(first);
    const falsePositives = [...assessment.refuted];
    let recheck = false;
    // A rejection with nothing actionable (no grounds, escalations, refuted findings or uncovered criteria) is re-checked too, so free-text issues are not silently dropped.
    const unexplained = (a: FindingsAssessment, v: ReviewVerdict) => v.verdict === "revise" && !a.grounds.length && !a.escalations.length && !a.refuted.length && !a.uncoveredCriteria.length;
    // An approval needs no re-check for refuted findings: nothing would be acted on either way.
    if ((needsRecheck(assessment) && !(verdict.verdict === "approve" && assessment.problems.length === 0)) || unexplained(assessment, verdict)) {
      recheck = true;
      await this.emit("findings-recheck", `${assessment.refuted.length} finding(s) did not reproduce, ${assessment.problems.length} incomplete, ${assessment.uncoveredCriteria.length} unmet criteria without a finding${unexplained(assessment, verdict) ? ", rejection without findings" : ""}; asking the reviewer to re-check`, "reviewer");
      const recheckGuard = this.reversalAfter(verdict);
      const retry = await this.turn(reviewer, `${recheckPrompt(assessment, unexplained(assessment, verdict) ? (verdict.reviewerIssues ?? []) : [])}${reversalNote(recheckGuard)}`);
      // Re-check ids use their own round label so they never collide with the first answer's ids.
      const parsed = /```json|\{/.test(retry.text) ? parseReview(retry.text, criteria, `${round}r`, this.reviewMustInspect, recheckGuard) : undefined;
      // An unparseable or legacy re-check answer keeps the first verdict and its validation.
      if (parsed?.findings && parsed.verdict !== "tradeoff" && !parsed.malformed?.length) {
        ({ verdict, assessment } = await check(parsed));
        for (const f of assessment.refuted) if (!falsePositives.some((p) => p.id === f.id)) falsePositives.push(f);
      }
    }
    const counts = verdict.findings!.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.validation!.status]: (acc[f.validation!.status] ?? 0) + 1 }), {});
    await this.emit("findings", `${verdict.findings!.length} finding(s): ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}${falsePositives.length ? `; ${falsePositives.length} false positive(s)` : ""}`, "reviewer");
    return this.findingsDisposition(verdict, assessment, falsePositives, recheck);
  }

  private findingsDisposition(verdict: ReviewVerdict, assessment: FindingsAssessment, falsePositives: ReviewFinding[], recheck: boolean): ReviewVerdict {
    const criteria = this.state.plan!.acceptanceCriteria ?? [];
    const base = { ...verdict, falsePositives, recheck };
    // Unmet criteria that no finding explains stay grounds (fail closed), stated as the reviewer's unexplained judgment.
    const uncovered = assessment.uncoveredCriteria.map((id) => `Acceptance criterion ${id} judged unmet without a structured finding (reviewer judgment, not independently validated): ${criteria[id - 1] ?? ""}`);
    const issues = [...assessment.grounds.map(formatFindingIssue), ...uncovered];
    /*
    FNXC:AutonomousRunReviewFindings 2026-12-25-01:41:
    Operator ruling after live run 51699466332 (L1): unresolved judgment findings block approval but never preempt correction of independently confirmed defects, and technically resolvable judgments get a bounded autonomous attempt first.
    - Confirmed defects requiring correction: always reach the coder.
    - Technically resolvable uncertainty (isResolvableJudgment): routed to the coder with the resolution instruction, once per criterion (counted from persisted rounds, so restart-safe); a repeat on an attempted criterion is an operator decision.
    - Genuine operator decisions: escalate when nothing confirmed is left to fix; beside a confirmed defect they are held pending, their criteria unmet, and escalate in the round no confirmed defect remains (review loop).
    */
    if (assessment.escalations.length) {
      const attempted = new Set(this.state.reviews.flatMap((r) => r.judgmentResolution?.criteria ?? []));
      const resolvable = assessment.escalations.filter((f) => isResolvableJudgment(f) && !f.criteria.some((id) => attempted.has(id)));
      const decisions = assessment.escalations.filter((f) => !resolvable.includes(f));
      const confirmedGrounds = assessment.grounds.filter((f) => f.validation?.status === "confirmed");
      const resolution = resolvable.length ? { judgmentResolution: { findings: resolvable.map((f) => f.id), criteria: [...new Set(resolvable.flatMap((f) => f.criteria))].sort((a, b) => a - b) } } : {};
      const routed = [...assessment.grounds.map(formatFindingIssue), ...resolvable.map(formatResolutionIssue), ...uncovered];
      if (decisions.length && !confirmedGrounds.length) {
        const retried = decisions.filter((f) => isResolvableJudgment(f));
        return { ...base, verdict: "revise", issues: [...decisions.map(formatFindingIssue), ...routed], escalation: `judgment finding(s) ${decisions.map((f) => f.id).join(", ")} need an operator decision${retried.length ? ` (autonomous resolution already attempted for criteria ${[...new Set(retried.flatMap((f) => f.criteria))].join(", ")})` : ""}${routed.length ? ` (${routed.length} other ground(s) also recorded)` : ""}`, escalationKind: "judgment" };
      }
      const round = this.state.reviews.length + 1;
      const held = new Set(decisions.flatMap((f) => f.criteria));
      return {
        ...base, verdict: "revise", issues: routed, ...resolution,
        ...(decisions.length ? { pendingJudgments: decisions.map((f) => ({ id: f.id, round, criteria: f.criteria, summary: f.summary })), criteria: verdict.criteria.map((c) => (held.has(c.id) ? { ...c, met: false } : c)) } : {}),
      };
    }
    /*
    FNXC:AutonomousRunReviewFindings 2026-12-23-22:59:
    An unmet criterion the reviewer still judges unmet after its re-check stays a coder ground (fail closed), stated as unvalidated reviewer judgment.
    Escalating it instead (bdafc742) stopped genuine defects such as a wrong value from ever reaching the coder; unsupported or evidence-gap judgements are already recovered by completeReviewAssessments before this point.
    */
    if (issues.length) return { ...base, verdict: "revise", issues };
    if (verdict.verdict === "approve") return base;
    // A rejection with no substantiated grounds: neither approved nor sent to the coder. Free-text issues are kept in the escalation for the operator.
    const refuted = falsePositives.map((f) => f.id).join(", ");
    const freeText = verdict.reviewerIssues ?? [];
    return { ...base, verdict: "revise", issues: [], escalationKind: "unsubstantiated", escalation: `the reviewer rejected the change, but no finding was substantiated${refuted ? ` (${refuted} did not reproduce)` : ""}${assessment.unsubstantiatedCriteria.length ? `; unsubstantiated criteria ${assessment.unsubstantiatedCriteria.join(", ")}` : ""}${freeText.length ? `; free-text issues (not validated): ${freeText.join(" | ")}` : ""}` };
  }

  private async requireBehavior(ws: Workspace, tree: string): Promise<BehaviorEvidence> {
    /*
    FNXC:AutonomousRunDifferential 2026-12-22-02:41:
    An active differential appends the controller's own behavior-preservation criterion after the standard criteria; the differential itself verifies it, so it is not an operator criterion to map.
    Any other trailing criterion still leaves the review unmapped (fail closed).

    FNXC:AutonomousRunBrowserReview 2026-12-22-03:55:
    An active browser review appends its controller-enforced frontend criterion last (setupFrontend runs after setupDifferential); the smoke check and logged browser evidence verify it, so it is stripped too.
    Only these two exact controller-owned criteria, in that trailing order, are exempt; anything else still fails closed.
    */
    const frontend = this.state.frontend;
    let criteria = this.state.plan!.acceptanceCriteria;
    if (frontend?.standardCriterion !== undefined && !frontend.disabledReason && criteria.at(-1) === FRONTEND_CRITERION) criteria = criteria.slice(0, -1);
    if (this.state.differential?.spec && criteria.at(-1)?.startsWith(DIFFERENTIAL_CRITERION)) criteria = criteria.slice(0, -1);
    const end = criteria.length - STANDARD_CRITERIA.length;
    if (end < 1 || STANDARD_CRITERIA.some((c,i) => c !== criteria[end+i])) throw new RunFailure("unmapped review criteria", "unapproved");
    const authoritative = suppliedOperatorChecks(this.options.sourceScope!).map(check => check.criterion);
    // FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: a run planned against operator checks never degrades to spec-only; removing the oracle after planning is refused (the same refusal behavioralContract raised before spec-only existed), not waived.
    if (!authoritative.length && (this.state.requirements ?? []).some(r => r.source === "operator")) throw new Error("missing or ambiguous behavioral criteria");
    const reviewable = criteria.slice(0, end);
    try {
      if (this.state.requirements) assertRequirementMapping(reviewable, this.state.requirements, authoritative, Boolean(this.state.decisions?.some(d => d.choice !== "reject")));
      else if (reviewable.length !== authoritative.length || authoritative.some((c,i) => reviewable[i] !== c))
        throw new Error("legacy criteria do not match operator checks");
    } catch (error) {
      throw new RunFailure(`unmapped or substituted requirement identity: ${error instanceof Error ? error.message : String(error)}`, "unapproved", false);
    }
    /*
    FNXC:AutonomousRunSpecOnly 2026-12-23-19:25:
    Without an operator oracle there is nothing to observe: approval rests on controller verification and the evidence-validated review.
    The evidence still binds the exact tree, base and policy, so commit and delivery revalidate the same approval; oracle "none" keeps the report from claiming independent proof.
    */
    if (!authoritative.length) {
      return { tree, baseCommit: ws.baseCommit, policyDigest: this.state.scopeDigest!, challenge: { secretDigest: "", replayed: 0 }, observations: [], oracle: "none" };
    }
    // FNXC:AutonomousRunVerification 2026-12-22-01:13: the challenge is drawn only now, after the tree is frozen; approval, commit and delivery of the same tree replay the same recorded challenge (behavior-challenge.ts).
    const runsRoot = dirname(this.runDir);
    const policy = this.state.scopeDigest!;
    try {
      // Only a candidate result is a verdict; an inconclusive observation, invalid operator material or an unbuildable dependency environment leaves the tree's challenge pending for replay.
      return await judgeBehavior(runsRoot, policy, tree, this.state.runId, (challenge) =>
        observeBehavior(ws, tree, this.options.sourceScope!, policy, authoritative, () => this.clampToDeadline(15_000), challenge, this.operatorEnvironments(), this.runtime));
    } catch (error) {
      throw new RunFailure(`abstaining from approval: ${error instanceof Error ? error.message : String(error)}`, "unapproved", false);
    }
  }

  /**
   * FNXC:AutonomousRunVerification 2026-12-22-03:36:
   * Delegated D-E: with an install command, the operator check observes each revision in its own controller-owned dependency environment under `<runDir>/operator-env` (operator-env.ts).
   * The install runs with the same untrusted child environment and egress filter as the workspace install, the run directory hidden, and never the coder's run venv.
   * Without an install command nothing is built and the check is byte-identical to before.
   */
  private operatorEnvironments(): OperatorEnvironments | undefined {
    const installCommand = this.state.installCommand;
    if (!installCommand) return undefined;
    return operatorEnvironments({
      root: join(this.runDir, "operator-env"), installCommand,
      nodeRuntime: requiresBehaviorNodeRuntime(this.options.sourceScope?.checks),
      ...(this.runtime ? { runtime: this.runtime } : {}),
      env: untrustedChildEnv({ filter: this.egress, home: this.childHome }),
      hide: [this.runDir], sandbox: this.sandbox,
      timeoutMs: () => this.clampToDeadline(15 * 60_000),
      onBuild: (revision, record) => this.emit("operator-env", `dependency environment for ${revision.slice(0, 12)} built with the install command (manifest ${record.manifestDigest.slice(0, 12)})`),
    });
  }

  private async validateDeliveryTree(ws: Workspace, commit: string): Promise<void> {
    const delivery = { ...ws, dir: join(this.runDir, "delivery") };
    const tree = await checkSourceTree(delivery, this.authorizedScope(), commit);
    if (!this.state.approval) return;
    const evidence = this.state.behaviorEvidence;
    if (tree !== this.state.approval.tree || evidence?.tree !== tree || evidence.policyDigest !== this.state.scopeDigest ||
        canonicalJson(await this.requireBehavior(delivery, tree)) !== canonicalJson(evidence)) {
      throw new RunFailure("reconstructed tree or behavioral evidence differs from approval");
    }
  }

  private async commit(ws: Workspace): Promise<void> {
    // Restricted-release browser evidence is a hard authorization boundary,
    // including on the unapproved local-commit path. Preserve candidate.patch,
    // but do not mint a Git commit for an unapproved browser-reviewed tree.
    if (this.state.frontend?.spec && !this.state.frontend.disabledReason && !this.state.approval) {
      throw new RunFailure("refusing to commit: browser review did not authorize this candidate", this.state.outcome ?? "unapproved", false);
    }
    this.lease.assertHeld();
    if (this.done("committing") && this.state.commit) return this.validateDeliveryTree(ws, this.state.commit);
    await checkSourceTree(ws, this.authorizedScope(), (await stagedCandidate(ws)).tree);
    await this.enter("committing");
    // The patch is rendered once: its hash must be the approval fingerprint, and it is exactly what the delivery clone applies.
    const patch = await binaryDiffAgainstBase(ws);
    const fingerprint = approvalFingerprint(patch);
    const approval = this.state.approval;
    if (approval && !isCurrentApprovalFingerprint(approval.diffSha256)) throw new RunFailure(LEGACY_APPROVAL_REFUSAL("commit"));
    if (approval && fingerprint !== approval.diffSha256) {
      throw new RunFailure(`refusing to commit: the workspace no longer matches the change approved in ${approval.round ? `review round ${approval.round}` : "verification"}; start a new run`);
    }
    const patchFile = join(this.runDir, "changes.patch");
    await writeFile(patchFile, patch);
    const title = this.state.plan?.title ?? this.state.task.split("\n")[0]!.slice(0, 60);
    const marker = `Autonomous Fusion run ${this.state.runId}.`;
    // FNXC:AutonomousRunProvenance 2026-12-21-06:19: machine-readable trailers (Fusion-Run-ID, task and engine identifiers) form the message's last paragraph so `git interpret-trailers --parse` reads them.
    const message = `${title}\n\n${marker}\n\nAssignment:\n${this.state.task.trimEnd()}\n${this.provenance ? `\n${commitTrailers(this.provenance)}\n` : ""}`;
    const deliveryDir = join(this.runDir, "delivery");
    const adopted = await this.interruptedCommit(ws, deliveryDir, marker, fingerprint);
    if (adopted) {
      await this.emit("commit-recovered", `adopting ${adopted.slice(0, 12)}, committed before the run was interrupted`);
      await this.validateDeliveryTree(ws, adopted);
      await this.verifyCleanSnapshot(ws, deliveryDir, adopted);
      this.state.commit = adopted;
    } else {
      // A trade-off candidate commit in the workspace never reaches the delivered branch: the delivery commit is built on the base commit from the approved patch alone (tradeoff-<id>.patch keeps the candidate).
      const delivery = await prepareDeliveryClone(ws, deliveryDir);
      const commit = await commitApprovedPatch(delivery, patchFile, message);
      if (await commitFingerprint(delivery.dir, ws.baseCommit, commit) !== fingerprint) {
        throw new RunFailure(`refusing to commit: the delivery commit ${commit.slice(0, 12)} does not reproduce the ${approval ? "approved" : "candidate"} change`);
      }
      await this.validateDeliveryTree(ws, commit);
      await this.verifyCleanSnapshot(ws, deliveryDir, commit);
      this.state.commit = commit;
    }
    await mirrorDeliveredCommit(ws, deliveryDir, this.state.commit);
    this.state.filesChanged = (await git(deliveryDir, ["diff", "--name-only", "--no-renames", ws.baseCommit, this.state.commit])).output.trim().split("\n").filter(Boolean);
    await this.emit("commit", `${this.state.commit.slice(0, 12)} on ${ws.branch} (${this.state.filesChanged.length} files)`);
    await this.complete("committing");
  }

  /** Whether delivery of `commit` is gated on a clean-snapshot verification: an approved change with a passing automated verification. */
  private cleanVerificationRequired(): boolean {
    return Boolean(this.state.approval && this.state.verifyCommand && this.state.verifications.at(-1)?.passed);
  }

  /** See CleanVerification. A failure is terminal: the approved change does not pass on its own, and nothing is delivered. */
  private async verifyCleanSnapshot(ws: Workspace, deliveryDir: string, commit: string): Promise<void> {
    if (!this.cleanVerificationRequired()) return;
    const previous = this.state.cleanVerification;
    if (previous?.commit === commit && previous.record.passed) return;
    const excluded = await ignoredInputs(ws);
    const dir = join(this.runDir, "clean-verify");
    await rm(dir, { recursive: true, force: true });
    await snapshotBase(join(deliveryDir, ".git", "objects"), commit, dir);
    await this.emit("clean-verify", `re-running \`${this.state.verifyCommand}\` on a clean checkout of ${commit.slice(0, 12)}${excluded.other.length ? `; ignored inputs not delivered: ${excluded.other.slice(0, 10).join(", ")}${excluded.other.length > 10 || excluded.truncated ? ", ..." : ""}` : ""}`);
    let install: CleanVerification["install"];
    if (this.state.installCommand) {
      const result = await this.runIsolatedShell(this.state.installCommand, dir, { timeoutMs: this.clampToDeadline(15 * 60_000) });
      install = { command: this.state.installCommand, exitCode: result.exitCode, timedOut: result.timedOut };
      if (result.exitCode !== 0 || result.timedOut) {
        await this.emit("install-failed", "clean checkout " + tailText(result.output, 2000));
        throw new RunFailure("clean worker installation failed", "failed", true);
      }
    }
    const { record, result } = await this.runVerifyCommand(dir, this.state.verifications.length);
    this.state.cleanVerification = { commit, dir, ...(install ? { install } : {}), record, excluded };
    await writeFile(join(this.runDir, "clean-verify.log"), `$ ${record.command}\n${result.output}\nexit=${record.exitCode} timedOut=${record.timedOut}\n`);
    await this.emit(record.passed ? "clean-verify-passed" : "clean-verify-failed", `${record.command} -> ${record.timedOut ? "timeout" : `exit ${record.exitCode}`} (${Math.round(record.durationMs / 1000)}s)`);
    await this.save();
    if (!record.passed) {
      const inputs = excluded.other.length ? `; it depends on ignored files present only in the workspace, which are not delivered: ${excluded.other.slice(0, 20).join(", ")}${excluded.other.length > 20 || excluded.truncated ? ", ..." : ""}` : excluded.generated.length ? `; generated files present only in the workspace (not delivered${install ? "" : ", and no install command rebuilds them"}): ${excluded.generated.slice(0, 10).join(", ")}` : "";
      throw new RunFailure(`refusing to commit: the approved change passes verification in the workspace but fails it on a clean checkout of the delivery commit ${commit.slice(0, 12)}${inputs}; see ${join(this.runDir, "clean-verify.log")}`, "failed", false);
    }
  }

  /**
   * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
   * A run interrupted between `git commit` and saving state finds its own final commit on top of the base with a clean tree; it is adopted instead of committing a second time.
   * Trade-off candidate commits carry the same run marker but a different subject, and are never adopted.
   *
   * FNXC:AutonomousRunDelivery 2026-12-21-10:46:
   * The commit lives in the controller-owned delivery clone; it is adopted only if it sits directly on the base, carries this run's marker and reproduces the change being committed.
   */
  private async interruptedCommit(ws: Workspace, deliveryDir: string, marker: string, fingerprint: string): Promise<string | undefined> {
    if (!this.resumed || !existsSync(join(deliveryDir, ".git"))) return undefined;
    const parent = await git(deliveryDir, ["rev-parse", "HEAD^"]);
    if (parent.exitCode !== 0 || parent.output.trim() !== ws.baseCommit) return undefined;
    const message = (await git(deliveryDir, ["log", "-1", "--format=%B"])).output;
    if (!message.includes(marker) || message.startsWith("Candidate pending operator decision")) return undefined;
    const head = await gitOk(deliveryDir, ["rev-parse", "HEAD"]);
    return await commitFingerprint(deliveryDir, ws.baseCommit, head) === fingerprint ? head : undefined;
  }

  private async deliver(ws: Workspace): Promise<void> {
    this.lease.assertHeld();
    if (!this.options.push && !this.options.pr) return;
    await this.enter("delivering");
    const lastVerification = this.state.verifications[this.state.verifications.length - 1];
    if (this.state.outcome === "unapproved" || !this.state.approval || (lastVerification && !lastVerification.passed)) {
      const eligibility = unverifiedDeliveryEligibility(this.state);
      if (this.options.deliverUnverified && this.state.commit && eligibility.eligible) {
        await this.pushAndOpenPr(ws, "unverified");
        await this.emit("delivered-unverified", `${this.state.commit.slice(0, 12)} pushed to ${ws.branch}${this.state.prUrl ? ` as draft ${this.state.prUrl}` : ""}; not approved: outcome stays ${this.state.outcome ?? "unapproved"}`);
        return;
      }
      await this.emit("delivery-skipped", `not pushing: work is not verified and approved${this.options.deliverUnverified ? ` (${eligibility.reason})` : ""}`);
      return;
    }
    await this.assertApproved(ws, "deliver");
    if (this.cleanVerificationRequired() && !(this.state.cleanVerification?.commit === this.state.commit && this.state.cleanVerification?.record.passed)) {
      throw new RunFailure(`refusing to deliver: commit ${this.state.commit?.slice(0, 12)} has no passing verification on a clean checkout; start a new run`, "failed", false);
    }
    // FNXC:AutonomousRunDelivery 2026-12-21-10:46: delivery always reads the controller-owned clone, never the coder's workspace; its commit must still be the run's commit and reproduce the approval.
    const delivery: Workspace = { ...ws, dir: join(this.runDir, "delivery") };
    const head = existsSync(join(delivery.dir, ".git")) ? (await git(delivery.dir, ["rev-parse", "HEAD"])).output.trim() : "";
    if (!isCurrentApprovalFingerprint(this.state.approval.diffSha256)) throw new RunFailure(LEGACY_APPROVAL_REFUSAL("deliver"));
    if (!this.state.commit || head !== this.state.commit || await commitFingerprint(delivery.dir, ws.baseCommit, this.state.commit) !== this.state.approval.diffSha256) {
      throw new RunFailure(`refusing to deliver: the delivery clone no longer holds the run's approved commit ${this.state.commit?.slice(0, 12)}; start a new run`);
    }
    await this.validateDeliveryTree(ws, this.state.commit);
    await this.pushAndOpenPr(ws, "verified");
    await this.complete("delivering");
  }

  /**
   * FNXC:AutonomousRunDelivery 2026-12-23-18:07:
   * Push the delivery clone's commit and optionally open the pull request. Verified delivery keeps the operator's --draft choice; unverified delivery is always a draft PR whose body starts with the unverified notice from renderReport.
   * The pushed and reported commit is always the delivery clone's HEAD, re-validated against the tree checks first.
   */
  private async pushAndOpenPr(ws: Workspace, kind: "verified" | "unverified"): Promise<void> {
    try {
      await this.publish(ws, kind);
      this.deliveryError = undefined;
    } catch (error) {
      this.deliveryError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      this.state.deliveryRefused = this.deliveryError;
      throw error;
    }
  }

  private async publish(ws: Workspace, kind: "verified" | "unverified"): Promise<void> {
    const delivery: Workspace = { ...ws, dir: join(this.runDir, "delivery") };
    const draft = kind === "unverified" ? true : Boolean(this.options.draftPr);
    if (kind === "unverified") {
      const head = existsSync(join(delivery.dir, ".git")) ? (await git(delivery.dir, ["rev-parse", "HEAD"])).output.trim() : "";
      if (!this.state.commit || head !== this.state.commit) throw new RunFailure(`refusing unverified delivery: the delivery clone does not hold the run's commit ${this.state.commit?.slice(0, 12)}`, this.state.outcome ?? "failed", false);
      await this.validateDeliveryTree(ws, this.state.commit);
    }
    const commit = this.state.commit;
    if (!commit) throw new RunFailure("refusing to deliver: the run has no commit", this.state.outcome ?? "failed", false);
    // FNXC:AutonomousRunDeliveryContract 2026-12-25-03:47: every publication, verified or unverified, first scans the exact delivered diff for credentials (publication-credentials.ts); a hit is an execution failure and nothing is pushed.
    // D1-CRED ruling: the scan covers every outgoing commit, blob, message and identity, and the pull-request title and body, before anything is pushed; the PR text is checked again right before it is sent (also on resume).
    const prTitle = this.state.plan?.title ?? "Fusion autonomous change";
    const refuse = (exposures: ReturnType<typeof credentialExposures>) => {
      if (exposures.length) throw new RunFailure(`refusing to publish: the candidate adds credential material (${exposures.map((e) => `${e.kind} in ${e.path}`).join("; ")}); nothing was published, the candidate stays in the run directory`, "failed", false);
    };
    const prText = () => [{ where: "pull request title", bytes: prTitle }, { where: "pull request body", bytes: renderReport({ ...this.state, deliveredAs: kind, pushed: true }, { forPullRequest: true }) }];
    if (!this.state.pushed) refuse(credentialExposures([...await outgoingContent(delivery.dir, ws.baseCommit, commit, ws.remoteWasEmpty), ...(this.options.pr ? prText() : [])]));
    this.state.deliveredAs = kind;
    await this.releaseWorkers();
    if (!this.state.pushed) {
      this.lease.assertHeld();
      await pushBranch(delivery, commit, ws.remoteWasEmpty);
      this.state.pushed = true;
      await this.emit("pushed", `origin/${ws.branch}${ws.remoteWasEmpty ? ` (also created base branch ${ws.baseBranch} on the empty remote)` : ""}`);
      await this.save();
    } else {
      // FNXC:AutonomousRunDelivery 2026-12-21-19:14: Codex acceptance F3. A push recorded by an earlier process is re-read from the remote; the branch may have moved or vanished while the run was stopped, and a pull request must only ever be opened for the delivered commit.
      const remoteHead = await remoteBranchHead(delivery);
      if (remoteHead !== this.state.commit) {
        throw new RunFailure(`refusing to continue delivery: origin/${ws.branch} now points at ${remoteHead || "nothing"}, not the delivered commit ${this.state.commit}; inspect the remote branch and start a new run`);
      }
    }
    await revalidateSavedPr(this.state, draft);
    if (this.options.pr && !this.state.prUrl) {
      const gh = parseGitHubRepo(ws.repo);
      if (!gh) {
        await this.emit("pr-skipped", "repository is not on GitHub; branch pushed only");
        return;
      }
      const existingPr = this.resumed ? await findOpenPullRequest({ ...gh, head: ws.branch }, commit, delivery.dir) : undefined;
      if (existingPr) await this.emit("pr-recovered", `${existingPr.url} was opened before the run was interrupted`);
      this.lease.assertHeld();
      const body = renderReport(this.state, { forPullRequest: true });
      if (!existingPr) refuse(credentialExposures([{ where: "pull request title", bytes: prTitle }, { where: "pull request body", bytes: body }]));
      const pr = existingPr ?? await createPullRequest({ ...gh, head: ws.branch, base: ws.baseBranch, title: prTitle, body, draft }, delivery.dir);
      // FNXC:AutonomousRunDelivery 2026-12-21-19:14: Codex acceptance F3. The run reports a pull request only when GitHub says it is exactly the delivered commit, from this repository's run branch, into the run's base, with the requested draft state; anything else fails closed and names the URL for the operator to inspect.
      const problems = pullRequestMismatch(pr, { ...gh, head: ws.branch, base: ws.baseBranch, commit, draft });
      if (problems.length > 0) throw new RunFailure(`refusing to report pull request ${pr.url}: ${problems.join("; ")}`);
      this.state.prUrl = pr.url;
      await this.emit("pr", `${this.state.prUrl}${kind === "unverified" ? " (draft, UNVERIFIED)" : ""}`);
    }
  }

  /**
   * FNXC:AutonomousRunDelivery 2026-12-23-18:07:
   * Failure-path delivery for --deliver-unverified: commit the candidate through the same delivery clone and gates, then push it as an unverified draft.
   * Any refusal (scope, protected blobs, browser authorization, push or PR problems) is reported as an event and never replaces the original failure.
   */
  private async deliverUnverified(ws: Workspace, reason: string): Promise<void> {
    if (!this.options.deliverUnverified || (!this.options.push && !this.options.pr)) return;
    if (this.state.outcome === "success") return;
    // A resumable interruption (deadline, budget, transient provider or infrastructure failure) keeps its candidate for --resume instead: committing now would freeze the work at this point.
    if (resumeDisposition(this.state).resumable) {
      await this.emit("unverified-delivery-deferred", "the run is resumable; the candidate is preserved for --resume instead of being delivered now");
      return;
    }
    // FNXC:AutonomousRunDeliveryContract 2026-12-25-03:47: only candidate-quality results publish; an execution failure (infrastructure, credentials, containment, integrity, delivery checks) or a policy refusal keeps its candidate and diagnostics local.
    const eligibility = unverifiedDeliveryEligibility(this.state);
    if (!eligibility.eligible) {
      await this.emit("unverified-delivery-withheld", eligibility.reason);
      return;
    }
    try {
      await this.commit(ws);
      await this.pushAndOpenPr(ws, "unverified");
      await this.emit("delivered-unverified", `${this.state.commit?.slice(0, 12)} pushed to ${ws.branch}${this.state.prUrl ? ` as draft ${this.state.prUrl}` : ""}; outcome stays ${this.state.outcome}: ${reason.slice(0, 200)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.deliveryRefused ??= message.slice(0, 500);
      await this.emit("unverified-delivery-refused", message).catch(() => {});
    }
  }
}
