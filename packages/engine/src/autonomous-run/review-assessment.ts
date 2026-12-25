import { criterionProbeEvidenceProblem, resolveProbeCitations } from "./probes.js";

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
  return criterionProbeEvidenceProblem(criterion, assessment.evidence, probes, tree, assessment.met) ?? (assessment.met ? outputModeCoverageGap(criterion, assessment.evidence, probes) : undefined);
}

/*
FNXC:AutonomousRunReviewEvidence 2026-12-25-01:51:
L2 (live run 51699466332, DealSpec#23 8052296740): the reviewer judged a requirement met on evidence from its JSON view alone while the default text view printed the wrong thing.
A requirement that names two or more output modes, or qualifies one structured mode in a parenthetical (its main clause then covers the default output as well), is met only on evidence for every mode: the evidence text or the commands of cited probes must name each, and the default output counts as covered by default/text wording or a cited probe that selects none of the qualified modes.
A gap goes through the existing targeted completion (completeReviewAssessments) and, if it stays open, the incomplete-assessment disposition: approval is blocked and controller-confirmed findings still reach the coder (R-A). An unmet judgement needs only one failing mode. Deliberately limited to output modes and exit status; general clause splitting is not attempted.
*/
const OUTPUT_MODES: ReadonlyArray<{ name: string; criterion: RegExp; evidence: RegExp; structured?: boolean }> = [
  { name: "JSON", criterion: /\bjson\b/i, evidence: /\bjson\b/i, structured: true },
  { name: "YAML", criterion: /\bya?ml\b/i, evidence: /\bya?ml\b/i, structured: true },
  { name: "XML", criterion: /\bxml\b/i, evidence: /\bxml\b/i, structured: true },
  { name: "HTML", criterion: /\bhtml\b/i, evidence: /\bhtml\b/i, structured: true },
  { name: "Markdown", criterion: /\bmarkdown\b/i, evidence: /\bmarkdown\b/i, structured: true },
  { name: "plain-text output", criterion: /\b(?:plain[- ]text|text (?:output|mode|format|view)|human[- ]readable)\b/i, evidence: /\b(?:text|plain|default|human[- ]readable|tabular|table)\b/i },
  { name: "standard output", criterion: /\b(?:stdout|standard output)\b/i, evidence: /\b(?:stdout|standard output)\b/i },
  { name: "standard error", criterion: /\b(?:stderr|standard error)\b/i, evidence: /\b(?:stderr|standard error)\b/i },
  { name: "exit status", criterion: /\bexit(?:s|ed|ing)?\s+(?:with\s+)?(?:code|status)\b/i, evidence: /\bexit(?:s|ed)?\b|\b(?:return|status) code\b|\$\?/i },
];
const DEFAULT_OUTPUT_EVIDENCE = /\b(?:text|plain|default|human[- ]readable|tabular|table)\b/i;

/** Why a met judgement's evidence does not cover every output mode its requirement names, if it does not. */
export function outputModeCoverageGap(criterion: string, evidence: string, probes: readonly Pick<ReviewProbeLike, "id" | "command">[] = []): string | undefined {
  const named = OUTPUT_MODES.filter((mode) => mode.criterion.test(criterion));
  const qualifiers = (criterion.match(/\([^()]*\)/g) ?? []).flatMap((group) => OUTPUT_MODES.filter((mode) => mode.structured && mode.criterion.test(group)));
  const outside = criterion.replace(/\([^()]*\)/g, " ");
  // A structured mode only in a parenthetical qualifies the main clause, which then states the default output's behavior too.
  const impliesDefault = qualifiers.length > 0 && !named.some((mode) => !mode.structured) && !qualifiers.some((mode) => mode.criterion.test(outside));
  const required = [...named.map((mode) => mode.name), ...(impliesDefault ? ["the default (unqualified) output"] : [])];
  if (required.length < 2) return undefined;
  const cited = resolveProbeCitations(evidence, probes).flatMap((citation) => citation.probes.map((probe) => probe.command));
  const text = [evidence, ...cited].join("\n");
  const missing = [
    ...named.filter((mode) => !mode.evidence.test(text)).map((mode) => mode.name),
    ...(impliesDefault && !DEFAULT_OUTPUT_EVIDENCE.test(evidence) && !cited.some((command) => !qualifiers.some((mode) => mode.criterion.test(command))) ? ["the default (unqualified) output"] : []),
  ];
  return missing.length ? `the requirement states behavior for several output modes (${required.join(", ")}); the met judgement's evidence does not cover ${missing.join(", ")}` : undefined;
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
