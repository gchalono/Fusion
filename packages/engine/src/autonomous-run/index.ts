/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Public surface of the standalone autonomous run pipeline (`fn run`).
 */
export { grantGraceRound, MAX_GRACE_REVIEW_ROUNDS, reviewStalled } from "./pipeline.js";
export { runAutonomousTask, loadRunState, resolveRunDir, defaultRunsRoot, newRunId, applyOperatorDecision, DecisionError, MAX_CONFLICT_CLAIMS, ResumeRefusedError, resumeDisposition } from "./pipeline.js";
export { parseTradeoffClaim, validateDecision, renderTradeoff, decisionSchema, interruptId } from "./tradeoff.js";
export type { TradeoffClaim, TradeoffReport, TradeoffAlternative, OperatorDecision, PendingInterrupt } from "./tradeoff.js";
export type { AutonomousRunOptions, AutonomousRunResult, RunState, RunEvent, RunOutcome, RunPhase } from "./pipeline.js";
export { STANDARD_CRITERIA, formatCriteria } from "./prompts.js";
export { parseModelRef, createRoleAgent, wrapSession } from "./agents.js";
export type { AgentRole, ModelRef, RoleAgent, RoleAgentFactory, CreateRoleAgentOptions, AgentTurnResult, UsageTotals } from "./agents.js";
export { renderReport } from "./report.js";
export { runStatus, unverifiedDeliveryEligibility, type RunStatus, type DeliveryOutcome, type ExecutionStatus, type VerificationStatus, type ReviewStatus, type DeliveryStatus } from "./run-status.js";
export { DEFAULT_THINKING_LADDER, THINKING_LEVELS, normalizeLadder, normalizeThinkingFlag, policyDiffers, pendingEscalation, escalationIsNoop, noteEscalationOutcomes, closePendingEscalations, effectiveEscalations, persistentRegression, initialReasoningState, nextRung, currentLevel } from "./reasoning.js";
export type { ReasoningState, ReasoningEscalation, EscalationTrigger, LevelUsage } from "./reasoning.js";
export { startFakeOpenAIServer, lastMessageText } from "./fake-openai-server.js";
export type { FakeTurn, FakeToolCall, FakeScriptEntry, FakeRequest, FakeOpenAIServer, FakeRouter } from "./fake-openai-server.js";
export { ensureProxyAwareDispatcher, proxyConfigured } from "./network.js";
export { createPythonEnv, isPythonProject } from "./python-env.js";
export { BudgetGuard, BudgetExceededError, BUDGET_REFUSAL } from "./budget.js";
export { SpendingPolicyError, paidModelReason } from "./spending-policy.js";
export type { BudgetOptions, BudgetSnapshot, ModelPricing } from "./budget.js";
export { checkFusionResolution, checkStaleBuild, fusionPreflight, fusionSourceCheckout, collectProvenance, commitTrailers, engineBuildStamp, engineSourceFile, findCheckout, findPackageDir, sanitizeRepo, FusionResolutionError, type EngineBuildStamp, type InvokerIdentity, type ProvenanceManifest } from "./provenance.js";
