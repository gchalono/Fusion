/**
 * A deterministic requirement ledger. Numeric review indices are presentation
 * only; stable OP-/REQ- IDs survive resume. Operator procedures remain the
 * sole authority for behavior approval. Reviewer claims are assessments, NOT
 * controller-observed proof.
 */
import { MAX_REVIEW_OBLIGATIONS } from "./plan-quality.js";
import { citedRequirements, isTraced, traceDiagnostics, type InventoryItem } from "./requirement-inventory.js";

export interface RequirementRecord {
  id: string;
  source: "operator" | "planner";
  criterion: string;
  reviewIndex: number;
  /** Inventory requirement identifiers a planner obligation cites (structural traceability only; the reviewer judges their meaning). */
  covers?: string[];
  review?: { round: number; met: boolean; evidence: string; kind: "reviewer_assessment" };
  controllerProof?: { tree: string; kind: "operator_behavior" };
}
export type RequirementAssessment = { id: number; met: boolean; evidence: string };
const id = (prefix: string, number: number) => `${prefix}-${String(number).padStart(3, "0")}`;

/** FNXC:AutonomousRunPlanning 2026-12-23-03:56: with an inventory, an untraceable obligation set is refused here too, so no caller can record obligations that skip the plan gate. */
export function createRequirements(operator: readonly string[], planner: readonly string[], inventory: readonly InventoryItem[] = []): RequirementRecord[] {
  if (!operator.length || operator.some(x => !x.trim())) throw new Error("operator behavioral criteria missing");
  if (!planner.length || planner.some(x => !x.trim())) throw new Error("planner review obligations missing");
  if (planner.length > MAX_REVIEW_OBLIGATIONS) throw new Error(`planner review obligations exceed the ${MAX_REVIEW_OBLIGATIONS}-item bounded review contract`);
  const untraceable = traceDiagnostics(inventory, planner);
  if (untraceable.length) throw new Error(`planner review obligations do not trace to the requirement inventory: ${untraceable.join("; ")}`);
  const traced = isTraced(inventory);
  return [
    ...operator.map((criterion, i) => ({ id: id("OP", i + 1), source: "operator" as const, criterion, reviewIndex: i + 1 })),
    ...planner.map((criterion, i) => ({ id: id("REQ", i + 1), source: "planner" as const, criterion, reviewIndex: operator.length + i + 1, ...(traced ? { covers: citedRequirements(criterion) } : {}) })),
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
