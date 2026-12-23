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

/** Find criteria that need more review evidence; an omission or irrelevant probe is never an implementation defect. */
export function reviewAssessmentGaps(
  criteria: readonly string[], assessments: readonly ReviewAssessmentLike[], probes: readonly ReviewProbeLike[], tree: string,
): number[] {
  const byId = new Map(assessments.map((assessment) => [assessment.id, assessment]));
  return criteria.flatMap((criterion, index) => {
    const assessment = byId.get(index + 1);
    return !assessment || !assessment.evidence.trim() || criterionProbeEvidenceProblem(criterion, assessment.evidence, probes, tree, assessment.met) ? [index + 1] : [];
  });
}
