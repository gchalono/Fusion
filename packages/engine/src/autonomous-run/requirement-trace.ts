/**
 * A deterministic requirement ledger. Numeric review indices are presentation
 * only; stable OP-/REQ- IDs survive resume. Operator procedures remain the
 * sole authority for behavior approval. Reviewer claims are assessments, NOT
 * controller-observed proof.
 */
export interface RequirementRecord {
  id: string;
  source: "operator" | "planner";
  criterion: string;
  reviewIndex: number;
  review?: { round: number; met: boolean; evidence: string; kind: "reviewer_assessment" };
  controllerProof?: { tree: string; kind: "operator_behavior" };
}
export type RequirementAssessment = { id: number; met: boolean; evidence: string };
const id = (prefix: string, number: number) => `${prefix}-${String(number).padStart(3, "0")}`;

const normalized = (criterion: string) => criterion.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * FNXC:AutonomousRunRequirements 2026-12-22-18:56:
 * The planner may only ADD review obligations. A planner criterion that merely restates an operator criterion (identical after trimming, collapsing whitespace and ignoring case) is not a new obligation.
 * The operator row already covers it with controller-observed proof, which is strictly stronger than a reviewer assessment.
 * Keeping the restatement would make the reviewer judge one requirement twice under two identities and grow the verdict contract beyond the requirements actually in force.
 * Every other planner criterion is kept verbatim and in order, so planner-added obligations are never silently discarded (P-04).
 */
export function plannerOnlyObligations(operator: readonly string[], planner: readonly string[]): string[] {
  const operatorKeys = new Set(operator.map(normalized));
  return planner.filter(criterion => !operatorKeys.has(normalized(criterion)));
}

/**
 * FNXC:AutonomousRunRequirements 2026-12-22-18:56:
 * An empty planner list is valid here: it means every planner criterion restated an operator criterion (see plannerOnlyObligations).
 * The structural plan gate (plan-quality.ts) still requires the planner to enumerate at least one obligation before this point.
 */
export function createRequirements(operator: readonly string[], planner: readonly string[]): RequirementRecord[] {
  if (!operator.length || operator.some(x => !x.trim())) throw new Error("operator behavioral criteria missing");
  if (planner.some(x => !x.trim())) throw new Error("planner review obligations missing");
  if (planner.length > 24) throw new Error("planner review obligations exceed the 24-item bounded review contract");
  return [
    ...operator.map((criterion, i) => ({ id: id("OP", i + 1), source: "operator" as const, criterion, reviewIndex: i + 1 })),
    ...planner.map((criterion, i) => ({ id: id("REQ", i + 1), source: "planner" as const, criterion, reviewIndex: operator.length + i + 1 })),
  ];
}

export function assertRequirementMapping(
  criteria: readonly string[], records: readonly RequirementRecord[], operator: readonly string[],
  allowOperatorDecisionAmendments = false,
): void {
  if (records.length !== criteria.length || records.filter(r => r.source === "operator").length !== operator.length ||
      records.some((r,i) => r.reviewIndex !== i+1 || r.criterion !== criteria[i] ||
        r.source !== (i < operator.length ? "operator" : "planner") ||
        r.id !== id(i < operator.length ? "OP" : "REQ", i < operator.length ? i+1 : i-operator.length+1)) ||
      operator.some((value,i) => criteria[i] !== value &&
        !(allowOperatorDecisionAmendments && criteria[i]?.startsWith(value + " [Operator decision ")))) {
    throw new Error("requirement identity mapping changed; refusal prevents substituting review obligations for operator checks");
  }
}
export function withReviewAssessments(
  requirements: readonly RequirementRecord[], round: number, assessments: readonly RequirementAssessment[],
): RequirementRecord[] {
  return requirements.map((entry) => {
    const assessment = assessments.find(a => a.id === entry.reviewIndex);
    return { ...entry, review: {
      round, met: assessment?.met === true, evidence: assessment?.evidence ?? "", kind: "reviewer_assessment" as const,
    } };
  });
}
export function withOperatorProof(requirements: readonly RequirementRecord[], tree: string): RequirementRecord[] {
  if (!/^[a-f0-9]{40}$/.test(tree)) throw new Error("operator evidence needs an exact Git tree");
  return requirements.map(r => r.source === "operator"
    ? { ...r, controllerProof: { tree, kind: "operator_behavior" as const } } : r);
}
