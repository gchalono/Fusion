/** Structural plan quality gate. Does not call a model or silently invent requirements.
 * One task step/file/criterion is sufficient for a simple assignment.
 * The authoritative operator behavior scope remains independent of this planner text.
 */
export interface PlanShape {
  title: string;
  steps: string[];
  files: string[];
  acceptanceCriteria: string[];
}
export function planDiagnostics(plan: PlanShape, jsonPresent: boolean, standardCriteriaCount: number): string[] {
  const issues: string[] = [];
  if (!jsonPresent) issues.push("no parseable plan JSON object");
  if (!plan.title?.trim()) issues.push("missing plan title");
  if (!Array.isArray(plan.steps) || !plan.steps.length || plan.steps.some(x => typeof x !== "string" || !x.trim()))
    issues.push("provide at least one concrete implementation step");
  if (!Array.isArray(plan.files) || !plan.files.length || plan.files.some(x => typeof x !== "string" || !x.trim()))
    issues.push("identify at least one expected file or module to inspect/change");
  const planned = Array.isArray(plan.acceptanceCriteria) ? plan.acceptanceCriteria.slice(0, -standardCriteriaCount || undefined) : [];
  if (!planned.length || planned.some(x => typeof x !== "string" || !x.trim()))
    issues.push("provide a verifiable review obligation for each task requirement");
  if (planned.length > 24) issues.push("limit the plan to 24 distinct, concrete review obligations; retain every operator requirement");
  if (new Set(planned.map(x => x.trim().toLowerCase())).size !== planned.length)
    issues.push("review obligations must be distinct, not duplicates");
  return issues;
}
/** Explicit, once-only correction. Invalid input is never accepted by guessing. */
export function planCorrectionPrompt(issues: readonly string[], assignment: string, frontendGuide?: string): string {
  return [
    "The previous plan cannot be used. Fix only the following structural problems:",
    ...issues.map((x,i) => `${i+1}. ${x}`),
    "Return exactly one fenced json plan object with title, summary, steps, files, acceptanceCriteria, verifyCommand and installCommand" + (frontendGuide ? ", and frontend." : "."),
    ...(frontendGuide ? ["A frontend task MUST retain its frontend declaration with start, url and criteria; a non-frontend task uses frontend: null. Do not omit it merely because the plan needs a correction.", frontendGuide] : []),
    "Keep all of the operator's requirements; include tests and interfaces affected by the change.",
    "Do not run code or make unrelated changes. Assignment (authoritative):",
    assignment,
  ].join("\n");
}
