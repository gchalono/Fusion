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
 *
 * FNXC:AutonomousRunReviewEvidence 2026-12-24-00:09:
 * Met and unmet judgements share one evidence rule (criterionProbeEvidenceProblem): evidence-gap wording, unrecorded or irrelevant cited probes, and, for a met judgement, cited probes that are not successful non-trivial probes of the reviewed candidate tree are all gaps.
 * The 22:59 variant relaxed met judgements to "some successful candidate probe"; acceptance finding S1 (DealSpec#23 comment 8014014006) showed that admitted evidence-gap wording, trivial probes and irrelevant probes on the approval side.
 */
export function assessmentEvidenceGap(criterion: string, assessment: ReviewAssessmentLike, probes: readonly ReviewProbeLike[], tree: string): string | undefined {
  if (!assessment.evidence.trim()) return "the assessment has no evidence";
  return criterionProbeEvidenceProblem(criterion, assessment.evidence, probes, tree, assessment.met);
}

/** Find criteria that need more review evidence; an omission or irrelevant probe is never an implementation defect. */
export function reviewAssessmentGaps(
  criteria: readonly string[], assessments: readonly ReviewAssessmentLike[], probes: readonly ReviewProbeLike[], tree: string,
): number[] {
  return reviewAssessmentGapReasons(criteria, assessments, probes, tree).map((gap) => gap.criterion);
}

/** The same gaps with the controller's reason for each, for the event log and the review record. */
export function reviewAssessmentGapReasons(
  criteria: readonly string[], assessments: readonly ReviewAssessmentLike[], probes: readonly ReviewProbeLike[], tree: string,
): Array<{ criterion: number; reason: string }> {
  const byId = new Map(assessments.map((assessment) => [assessment.id, assessment]));
  return criteria.flatMap((criterion, index) => {
    const assessment = byId.get(index + 1);
    const reason = assessment ? assessmentEvidenceGap(criterion, assessment, probes, tree) : "the criterion was not assessed";
    return reason ? [{ criterion: index + 1, reason }] : [];
  });
}
