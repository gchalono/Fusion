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

export function createRequirements(operator: readonly string[], planner: readonly string[]): RequirementRecord[] {
  if (!operator.length || operator.some(x => !x.trim())) throw new Error("operator behavioral criteria missing");
  if (!planner.length || planner.some(x => !x.trim())) throw new Error("planner review obligations missing");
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

/** Translate frontend indices from the original planner criteria to the
 * appended REQ-* section. Reject invalid IDs instead of silently reusing an
 * unrelated OP-* index. The trusted browser enforcement remains unchanged.
 */
export function mapPlannerFrontend(
  frontend: unknown, plannerCount: number, operatorCount: number,
): unknown {
  if (frontend === null || frontend === undefined) return frontend;
  if (!frontend || typeof frontend !== "object" || Array.isArray(frontend)) throw new Error("invalid planner frontend declaration");
  const raw = frontend as Record<string, unknown>;
  if (!Array.isArray(raw.criteria)) throw new Error("planner frontend needs explicit criterion references");
  const ids = raw.criteria.map(v => Number(v));
  if (!ids.length || ids.some(n => !Number.isSafeInteger(n) || n < 1 || n > plannerCount))
    throw new Error("planner frontend references invalid or unsupported requirement ids");
  return { ...raw, criteria: ids.map(n => n + operatorCount) };
}
