import { criterionProbeEvidenceProblem } from "./probes.js";

export interface ReviewAssessmentLike {
  id: number;
  met: boolean;
  evidence: string;
}
export interface ReviewProbeLike {
  id: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  workspace?: { kind: "candidate" | "base_reference" | "unknown"; tree: string };
}

/**
 * FNXC:AutonomousRunReviewEvidence 2026-12-23-22:59:
 * Why one criterion assessment needs targeted reviewer completion, if it does. A gap is never an implementation defect and never reaches the coder.
 * Missing rows and empty evidence are gaps.
 * An unmet judgement is a gap when its own evidence describes an evidence gap, or cites probes that do not assess that criterion on the reviewed candidate tree (csvstats smoke 51424720342: a README requirement judged unmet from CSV output).
 * A met judgement is a gap only when it cites probe ids and none of them is a successful probe of the reviewed candidate tree (base-reference or unrecorded probes cannot support candidate approval).
 * Met judgements are not second-guessed by the keyword category heuristic: hosted run 51444374564 showed it re-opening complete matrices whose criteria cite a real candidate test run (a criterion mentioning README or maintainability), spending reviewer turns no scripted or bounded session has.
 * Whether a traced approval cites executed evidence at all stays with requireExecutedEvidence.
 */
export function assessmentEvidenceGap(criterion: string, assessment: ReviewAssessmentLike, probes: readonly ReviewProbeLike[], tree: string): string | undefined {
  if (!assessment.evidence.trim()) return "the assessment has no evidence";
  if (!assessment.met) return criterionProbeEvidenceProblem(criterion, assessment.evidence, probes, tree, false);
  const ids = assessment.evidence.match(/\bP\d+\b/g) ?? [];
  if (!ids.length) return undefined;
  const supported = ids.some((id) => probes.some((probe) => probe.id === id && probe.workspace?.kind === "candidate" && probe.workspace.tree === tree && probe.exitCode === 0 && !probe.timedOut));
  return supported ? undefined : "no cited probe is a successful probe of the reviewed candidate tree";
}

/** Find criteria that need more review evidence; an omission or irrelevant probe is never an implementation defect. */
export function reviewAssessmentGaps(
  criteria: readonly string[], assessments: readonly ReviewAssessmentLike[], probes: readonly ReviewProbeLike[], tree: string,
): number[] {
  const byId = new Map(assessments.map((assessment) => [assessment.id, assessment]));
  return criteria.flatMap((criterion, index) => {
    const assessment = byId.get(index + 1);
    return !assessment || assessmentEvidenceGap(criterion, assessment, probes, tree) ? [index + 1] : [];
  });
}
