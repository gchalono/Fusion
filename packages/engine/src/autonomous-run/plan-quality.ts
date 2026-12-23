/** Structural plan quality gate. Does not call a model or silently invent requirements.
 * One task step/file/criterion is sufficient for a simple assignment.
 * The authoritative operator behavior scope remains independent of this planner text.
 */
/*
FNXC:AutonomousRunPlanning 2026-12-23-03:48:
M1 live run 51236857612 failed at planning: "limit the plan to 24 distinct, concrete review obligations; retain every operator requirement".
The bound is kept. It bounds the reviewer's per-criterion judgement list (operator checks + planner obligations + standard criteria), which is judged one by one in a single JSON verdict.
The defect was that the planner was told the bound only after failing, while its system prompt demanded one criterion per requirement with compound requirements split, which a large specification cannot satisfy within the bound.
Requirement coverage is preserved by grouping: one obligation may cover several related requirements, provided it names each one; the reviewer judges such an obligation met only if every named requirement is met.

FNXC:AutonomousRunPlanning 2026-12-23-04:05:
Operator review of Claude-2's audit (PR #112): naming requirements in prose is not enforceable. Grouping is now traced through the controller's requirement inventory (requirement-inventory.ts): obligations cite stable identifiers, planGate refuses missing, unknown and over-grouped identifiers, an assignment beyond 24 obligations of MAX_REQUIREMENTS_PER_OBLIGATION fails before planning, and parseReview counts a grouped criterion met only when every cited requirement is marked met.
No hierarchical planning, extra model call or stronger model is introduced.
*/
export const MAX_REVIEW_OBLIGATIONS = 24;
/*
FNXC:AutonomousRunPlanning 2026-12-23-03:56:
Provisional engineering choice (Claude-2's proposal, not an established optimum): one review obligation may cite at most 4 inventory requirements.
Reviewer capacity: the verdict judges at most 24 obligations plus the operator and standard criteria (about 29 entries), each grouped entry reporting a per-requirement boolean, so 4 keeps both the per-entry judgement and the verdict within the 12000-token output bound.
M1 specification: the Ledgerline execution payload (SPEC.md plus the generated permitted-files list) has 70 inventory items, 5 of them introducers implied by their nested items, so 65 requirements must be cited.
At 4 per obligation it needs at least 17 of 24 obligations (7 spare); at 3 it would need 22 (capacity 72, 2 spare), which leaves the planner almost no room to keep unrelated requirements apart.
Revisit with reviewer evidence from a live run rather than raising it to fit a larger specification.
*/
export const MAX_REQUIREMENTS_PER_OBLIGATION = 4;

/** Planner guidance shared by the system prompt and the correction, so the bound is known before the first plan and the remedy never drops a requirement. */
export const REVIEW_OBLIGATION_GUIDE = `List acceptance criteria as review obligations a reviewer can check against code and tests: at most ${MAX_REVIEW_OBLIGATIONS}, each distinct. Every operator requirement must be covered by an obligation; do not drop or soften any. When there are more requirements than obligations, group related requirements (the same route, feature or rule) into one obligation that names every requirement it covers, for example "POST /api/register: 201 on success without password or hash material in the body; 400 for an invalid email; 400 for a password shorter than 8 characters; 409 for an already registered email". Otherwise use one obligation per requirement.`;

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
  if (planned.length > MAX_REVIEW_OBLIGATIONS) issues.push(`the plan lists ${planned.length} review obligations; limit the plan to ${MAX_REVIEW_OBLIGATIONS} distinct, concrete review obligations by grouping related requirements into one obligation that names each requirement it covers; retain every operator requirement`);
  // FNXC:AutonomousRunPlanning 2026-12-23-03:56: Claude-2 P3 gap: obligations that differ only in case, whitespace or punctuation are duplicates.
  if (new Set(planned.map(x => typeof x === "string" ? x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : x)).size !== planned.length)
    issues.push("review obligations must be distinct, not duplicates");
  return issues;
}
/** Explicit, once-only correction. Invalid input is never accepted by guessing. */
export function planCorrectionPrompt(issues: readonly string[], assignment: string, frontendGuide?: string, inventorySection = ""): string {
  return [
    "The previous plan cannot be used. Fix only the following structural problems:",
    ...issues.map((x,i) => `${i+1}. ${x}`),
    "Return exactly one fenced json plan object with title, summary, steps, files, acceptanceCriteria, verifyCommand and installCommand" + (frontendGuide ? ", and frontend." : "."),
    ...(frontendGuide ? ["A frontend task MUST retain its frontend declaration with start, url and criteria; a non-frontend task uses frontend: null. Do not omit it merely because the plan needs a correction.", frontendGuide] : []),
    "Keep all of the operator's requirements; include tests and interfaces affected by the change.",
    REVIEW_OBLIGATION_GUIDE,
    "Do not run code or make unrelated changes. Assignment (authoritative):",
    assignment,
  ].join("\n") + inventorySection;
}
