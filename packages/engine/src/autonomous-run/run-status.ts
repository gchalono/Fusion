/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-03:45:
 * Operator directive "Decouple Delivery from Review Approval": a run reports four independent statuses (execution, verification, review, delivery) and ends in one of three delivery outcomes.
 * - verified delivery: approved by the independent reviewer and verified by the controller; the pull request is opened as the operator asked.
 * - unverified delivery: the reviewer's assessment stayed incomplete, disputed or negative, or verification still failed, after the bounded corrective loop; the best candidate is delivered as a DRAFT pull request that discloses everything outstanding and never claims approval.
 * - execution failure: infrastructure, credential, containment or repository-integrity failures; nothing is published, diagnostics and the candidate patch are preserved.
 * Everything here is a pure function of the persisted state, so the CLI, the report, the pull-request body and the workflow read one classification.
 * A state written before this contract is classified from its own recorded fields (deliveredAs, approval, outcome) and is never upgraded: an unverified delivery is never reported as verified.
 */
import { resumeDisposition, type RunState } from "./pipeline.js";
import { isBlocking } from "./findings.js";

export type ExecutionStatus = "in_progress" | "completed" | "limit_reached" | "blocked" | "awaiting_operator" | "interrupted" | "failed";
export type VerificationStatus = "passed" | "failed" | "not_run";
export type ReviewStatus = "approved" | "changes_requested" | "incomplete" | "disputed" | "skipped" | "not_reached";
export type DeliveryStatus = "verified" | "unverified_draft_pr" | "unverified_branch" | "local_only" | "not_requested" | "deferred" | "withheld" | "refused";
/** The three delivery outcomes of the contract, plus "not_delivered" for a run that published nothing without an execution failure (delivery not requested, verified-only delivery withheld, or awaiting an operator decision). An interrupted execution (resumable) counts as an execution failure: it delivered nothing and keeps its candidate for --resume. */
export type DeliveryOutcome = "verified_delivery" | "unverified_delivery" | "execution_failure" | "not_delivered";

export interface RunStatus {
  execution: ExecutionStatus;
  verification: VerificationStatus;
  review: ReviewStatus;
  delivery: DeliveryStatus;
  outcome: DeliveryOutcome;
  /** What a reader must know before trusting the candidate: failed verification, unmet criteria, open findings, incomplete assessments, unresolved disputes. Empty only for a verified delivery or an approved, verified local result. */
  outstanding: string[];
}

type StatusState = Pick<RunState, "outcome" | "failureReason" | "verifications" | "reviews" | "approval" | "disputes" | "deliveredAs" | "pushed" | "prUrl" | "delivery" | "stagnation" | "plan"> & Partial<RunState>;

/** A stall caused by the source-scope gate is a containment refusal, not a candidate-quality result. */
function containmentStall(state: StatusState): boolean {
  return state.outcome === "stalled" && Boolean(state.stagnation?.evidence?.some((e) => e === "failing check: scope"));
}

export function executionStatus(state: StatusState): ExecutionStatus {
  const outcome = state.outcome;
  if (outcome === undefined) return "in_progress";
  if (outcome !== "success" && resumeDisposition(state as RunState).resumable) return "interrupted";
  if (state.deliveryRefused) return "failed";
  if (outcome === "success") return "completed";
  if (outcome === "tradeoff_required") return "awaiting_operator";
  if (outcome === "failed") return state.failureKind === "candidate" ? "completed" : "failed";
  if (containmentStall(state)) return "failed";
  if (outcome === "blocked") return "blocked";
  if (outcome === "budget_exhausted" || outcome === "timed_out") return "limit_reached";
  return "completed";
}

export function verificationStatus(state: StatusState): VerificationStatus {
  const last = state.verifications.at(-1);
  return last ? (last.passed ? "passed" : "failed") : "not_run";
}

export function reviewStatus(state: StatusState): ReviewStatus {
  if (state.approval) return state.reviews.length ? "approved" : "skipped";
  const last = state.reviews.at(-1);
  if (!last) return "not_reached";
  if (state.disputes?.some((d) => d.status === "pending" || d.rulings?.some((r) => r.decision === "unresolved"))) return "disputed";
  if (last.pendingJudgments?.length || last.requirementConsistency?.unresolved?.length) return "disputed";
  if (last.incompleteAssessment || last.malformedRepair || last.escalation) return "incomplete";
  return "changes_requested";
}

/**
 * Whether a run that ended without verified approval may publish its candidate as an unverified draft (deterministic whitelist).
 * Candidate-quality results qualify: review not approved, incomplete or disputed, repair or review stalled, coder blocked, bounded limits reached, and verification or the differential still failing after the repair budget (failureKind "candidate").
 * Everything else does not: a provider policy refusal, any other failure (infrastructure, credentials, integrity, delivery checks), a containment stall, a resumable interruption (kept for --resume) and a pending operator trade-off decision.
 */
export function unverifiedDeliveryEligibility(state: StatusState): { eligible: boolean; reason: string } {
  const outcome = state.outcome;
  if (outcome === "success") return { eligible: false, reason: "the run succeeded; verified delivery applies" };
  if (state.deliveryRefused) return { eligible: false, reason: `a delivery protection refused publication: ${state.deliveryRefused}` };
  if (state.failureClass === "policy_refusal") return { eligible: false, reason: "a provider policy refusal is terminal and needs operator review" };
  if (outcome === "tradeoff_required") return { eligible: false, reason: "a requirement conflict awaits the operator's decision" };
  if (outcome !== undefined && resumeDisposition(state as RunState).resumable) return { eligible: false, reason: "the run is resumable; the candidate is preserved for --resume" };
  if (containmentStall(state)) return { eligible: false, reason: "the candidate changes paths outside the authorized source scope" };
  if (outcome === "failed" && state.failureKind !== "candidate") return { eligible: false, reason: "execution failure: nothing is published" };
  return { eligible: true, reason: "candidate-quality result after the bounded corrective loop" };
}

export function deliveryStatus(state: StatusState): DeliveryStatus {
  // A publication a delivery protection refused or that failed part-way is never reported as delivered, even when the branch was already pushed.
  if (state.deliveryRefused) return "refused";
  if (state.deliveredAs === "verified" && (state.pushed || state.prUrl)) return "verified";
  if (state.deliveredAs === "unverified" && state.prUrl) return "unverified_draft_pr";
  if (state.deliveredAs === "unverified" && state.pushed) return "unverified_branch";
  if (state.delivery && !state.delivery.push && !state.delivery.pr) return state.outcome === "success" ? "local_only" : "not_requested";
  if (state.outcome !== undefined && state.outcome !== "success" && resumeDisposition(state as RunState).resumable) return "deferred";
  if (!state.delivery) return state.pushed ? "withheld" : "not_requested";
  return "withheld";
}

/** Everything still open about the candidate, in the words of the record (criteria by number and text, findings by id). */
export function outstandingItems(state: StatusState): string[] {
  const items: string[] = [];
  if (state.deliveryRefused) items.push(`publication did not complete: ${state.deliveryRefused}`);
  const last = state.verifications.at(-1);
  if (last && !last.passed) items.push(`verification failed: \`${last.command}\` ${last.timedOut ? "timed out" : `exited ${last.exitCode}`}`);
  if (!last) items.push("no verification command ran");
  if (state.approval) return items;
  const review = state.reviews.at(-1);
  if (!review) {
    items.push("no independent review was completed");
    return items;
  }
  const criteria = state.plan?.acceptanceCriteria ?? [];
  const dismissed = new Set((state.disputes ?? []).flatMap((d) => (d.rulings ?? []).filter((r) => r.decision === "dismiss").map((r) => r.findingId)));
  const gaps = new Set((review.incompleteAssessment?.gaps ?? []).map((g) => g.criterion));
  for (const gap of review.incompleteAssessment?.gaps ?? []) items.push(`criterion ${gap.criterion} not assessed by the reviewer (${gap.reason}): ${criteria[gap.criterion - 1] ?? "?"}`);
  criteria.forEach((text, i) => {
    const result = review.criteria?.find((c) => c.id === i + 1);
    if (gaps.has(i + 1)) return;
    if (!result) items.push(`criterion ${i + 1} not assessed: ${text}`);
    else if (!result.met) items.push(`criterion ${i + 1} judged unmet: ${text}`);
  });
  for (const f of review.findings ?? []) {
    if (!isBlocking(f) || dismissed.has(f.id) || f.validation?.status === "not_reproduced") continue;
    const validation = f.validation?.status === "confirmed" ? "reproduced by the controller" : f.validation?.status === "unverified" ? "not independently verified" : "reviewer judgment";
    items.push(`open finding ${f.id} (${f.severity}, ${validation}${f.normative === "unestablished" ? "; no requirement text quoted" : ""}): ${f.summary}`);
  }
  if (review.escalation) items.push(`review not concluded: ${review.escalation}`);
  for (const d of state.disputes ?? []) {
    if (d.status === "pending") items.push(`dispute ${d.id} not adjudicated`);
    for (const r of d.rulings ?? []) if (r.decision === "unresolved") items.push(`dispute ${d.id}: ${r.findingId} unresolved (needs an operator decision)`);
  }
  if (state.outcome && state.outcome !== "success" && state.failureReason) items.push(`run ended ${state.outcome}: ${state.failureReason}`);
  return items;
}

export function runStatus(state: StatusState): RunStatus {
  const execution = executionStatus(state);
  const delivery = deliveryStatus(state);
  const outcome: DeliveryOutcome = delivery === "verified" ? "verified_delivery"
    : delivery === "unverified_draft_pr" || delivery === "unverified_branch" ? "unverified_delivery"
      : execution === "failed" || execution === "interrupted" ? "execution_failure" : "not_delivered";
  return { execution, verification: verificationStatus(state), review: reviewStatus(state), delivery, outcome, outstanding: outcome === "verified_delivery" ? [] : outstandingItems(state) };
}
