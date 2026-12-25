/**
 * A deterministic requirement ledger. Numeric review indices are presentation
 * only; stable OP-/REQ- IDs survive resume. Operator procedures remain the
 * sole authority for behavior approval. Reviewer claims are assessments, NOT
 * controller-observed proof.
 */
import { citedRequirements, isTraced, requiredRequirements, type InventoryItem } from "./requirement-inventory.js";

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

/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:56: with an inventory, an untraceable obligation set is refused here too, so no caller can record obligations that skip the plan gate.
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54: the fixed 24-obligation bound is gone (the plan gate sizes the reviewer's verdict instead); the obligations reaching here are normalized (normalizeObligations), so a required identifier left uncited or an unknown identifier cited is a controller defect and still refused.
 */
/** FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: `specOnly` permits zero operator rows (no operator oracle); every requirement is then a planner obligation traced to the inventory. */
export function createRequirements(operator: readonly string[], planner: readonly string[], inventory: readonly InventoryItem[] = [], options: { specOnly?: boolean } = {}): RequirementRecord[] {
  if ((!operator.length && !options.specOnly) || operator.some(x => !x.trim())) throw new Error("operator behavioral criteria missing");
  if (!planner.length || planner.some(x => !x.trim())) throw new Error("planner review obligations missing");
  if (isTraced(inventory)) {
    const known = new Set(inventory.map(item => item.id));
    const cited = new Set(planner.flatMap(citedRequirements));
    const unknown = [...cited].filter(x => !known.has(x));
    const missing = requiredRequirements(inventory).filter(item => !cited.has(item.id)).map(item => item.id);
    if (unknown.length || missing.length) throw new Error(`planner review obligations do not trace to the requirement inventory: ${[unknown.length ? `unknown ${unknown.join(", ")}` : "", missing.length ? `uncited ${missing.join(", ")}` : ""].filter(Boolean).join("; ")}`);
  }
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
