/**
 * FNXC:AutonomousRunSpecFidelity 2026-12-24-20:25:
 * Round 6 N1 (live run 51557681503, csvstats): the planner cited the type-independent header-only requirement S-009 in both the numeric criterion 3 and the text criterion 4.
 * The reviewer judged the same probe (P1, the same input and output) as satisfying S-009 under criterion 3 and violating it under criterion 4. The controller judged criteria independently, so it did not notice that the verdict contradicted itself.
 * The finding behind criterion 4 demanded a text summary for empty columns, which no specification text requires, and it drove two rounds of corrective coding.
 *
 * A requirement has one meaning. When one verdict marks the same inventory requirement met under one criterion and unmet under another, the controller treats that as a contradiction the verdict has to resolve before it can authorize anything:
 * - the same reviewer gets one bounded reconciliation turn, carrying the verbatim requirement text, which governs over the planner's criterion wording;
 * - the contradiction is resolved when the restated verdict is consistent, or when a "distinctions" entry names the concrete input or condition that differs between the criteria (conditions that genuinely differ are not a contradiction);
 * - otherwise the conflicting criteria stay unmet and the verdict cannot approve. Only controller-confirmed findings outside the conflict reach the coder; with none, the run escalates to the operator.
 * Deterministic detection; model judgement only in the one reconciliation turn. No new agent, no recursion. Settled adjudications (disputes.ts) are applied by the existing paths and are not reopened here.
 */
import type { CriterionResult } from "./prompts.js";
import { requirementText, type InventoryItem } from "./requirement-inventory.js";

/** One inventory requirement judged met under some criteria and unmet under others in the same verdict. */
export interface RequirementConflict {
  requirement: string;
  /** Criteria whose own "requirements" map marks the requirement true. */
  met: number[];
  /** Criteria whose own "requirements" map marks it false. */
  unmet: number[];
}

/** The reviewer's statement that the conflicting judgements concern different behaviour, inputs or conditions. */
export interface RequirementDistinction {
  requirement: string;
  criteria: number[];
  difference: string;
}

/** A requirement whose judgement the round settled, for later rounds' prompts. */
export interface SettledRequirementJudgement {
  requirement: string;
  criteria: number[];
  judgement: "met" | "unmet" | "distinct";
  difference?: string;
}

/** The controller's record of one round's requirement-consistency check (ReviewVerdict and ReviewRecord). */
export interface RequirementConsistency {
  /** Conflicts in the verdict before reconciliation. */
  conflicts: RequirementConflict[];
  /** The reviewer gave a usable restated verdict in the reconciliation turn. */
  restated: boolean;
  /** Accepted distinctions (each covers every criterion of its conflict). */
  distinctions: RequirementDistinction[];
  /** Conflicts left after reconciliation: their criteria are unmet and the round cannot approve. */
  unresolved: RequirementConflict[];
  /** How each originally conflicting requirement ended, for later rounds. */
  settled: SettledRequirementJudgement[];
  /** Controller-confirmed findings outside the unresolved conflicts that were routed to the coder. */
  routedFindings: string[];
  /** Controller-confirmed findings not routed because they rest on a conflict the reviewer restated after the reconciliation request (R9-N1); they stay open findings of the round. */
  withheldFindings?: string[];
}

/** Minimum length of a distinction: it must name the differing input or condition, not merely assert that one exists. */
export const MIN_DISTINCTION_CHARS = 40;

/** Every requirement marked explicitly true under one criterion and explicitly false under another in the same verdict. */
export function requirementConflicts(criteria: readonly CriterionResult[]): RequirementConflict[] {
  const byRequirement = new Map<string, RequirementConflict>();
  for (const c of [...criteria].sort((a, b) => a.id - b.id)) {
    for (const [requirement, value] of Object.entries(c.requirements ?? {})) {
      const entry = byRequirement.get(requirement) ?? { requirement, met: [], unmet: [] };
      (value === true ? entry.met : entry.unmet).push(c.id);
      byRequirement.set(requirement, entry);
    }
  }
  return [...byRequirement.values()].filter((e) => e.met.length && e.unmet.length).sort((a, b) => a.requirement.localeCompare(b.requirement));
}

/** Well-formed distinctions from a verdict's "distinctions" field; anything else is ignored. */
export function parseDistinctions(value: unknown): RequirementDistinction[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const item = entry && typeof entry === "object" && !Array.isArray(entry) ? entry as Record<string, unknown> : {};
    const difference = typeof item.difference === "string" ? item.difference.trim() : "";
    const criteria = Array.isArray(item.criteria) ? item.criteria.filter((id): id is number => typeof id === "number" && Number.isInteger(id)) : [];
    return typeof item.requirement === "string" && criteria.length >= 2 && difference.length >= MIN_DISTINCTION_CHARS ? [{ requirement: item.requirement.trim(), criteria, difference }] : [];
  });
}

/** A conflict is explained only by a distinction for its requirement that covers every criterion in it. */
export function isDistinguished(conflict: RequirementConflict, distinctions: readonly RequirementDistinction[]): boolean {
  return distinctions.some((d) => d.requirement === conflict.requirement && [...conflict.met, ...conflict.unmet].every((id) => d.criteria.includes(id)));
}

/** Criteria taking part in any of the conflicts. */
export function contestedCriteria(conflicts: readonly RequirementConflict[]): Set<number> {
  return new Set(conflicts.flatMap((c) => [...c.met, ...c.unmet]));
}

/** How each originally conflicting requirement ended in the final verdict. */
export function settledJudgements(conflicts: readonly RequirementConflict[], final: readonly CriterionResult[], distinctions: readonly RequirementDistinction[]): SettledRequirementJudgement[] {
  return conflicts.flatMap((conflict): SettledRequirementJudgement[] => {
    const criteria = [...conflict.met, ...conflict.unmet].sort((a, b) => a - b);
    const values = criteria.map((id) => final.find((c) => c.id === id)?.requirements?.[conflict.requirement]).filter((v): v is boolean => typeof v === "boolean");
    const distinction = distinctions.find((d) => d.requirement === conflict.requirement);
    if (values.length && values.every((v) => v)) return [{ requirement: conflict.requirement, criteria, judgement: "met" as const }];
    if (values.length && values.every((v) => !v)) return [{ requirement: conflict.requirement, criteria, judgement: "unmet" as const }];
    if (distinction && isDistinguished(conflict, distinctions)) return [{ requirement: conflict.requirement, criteria, judgement: "distinct" as const, difference: distinction.difference }];
    return [];
  });
}

const conflictLine = (c: RequirementConflict, criteriaText: readonly string[], inventory: readonly InventoryItem[]) => {
  const item = inventory.find((i) => i.id === c.requirement);
  const text = item ? requirementText(inventory, item) : "(not in the requirement inventory)";
  const list = (ids: number[]) => ids.map((id) => `${id} ("${(criteriaText[id - 1] ?? "").slice(0, 160)}")`).join(", ");
  return `- ${c.requirement}, verbatim: "${text}"\n  marked met under criteria ${list(c.met)}; marked unmet under criteria ${list(c.unmet)}`;
};

/** The one reconciliation turn: same reviewer session, verbatim requirement text, both outcomes stated. */
export function reconciliationRequest(conflicts: readonly RequirementConflict[], criteriaText: readonly string[], inventory: readonly InventoryItem[]): string {
  return [
    "Requirement consistency check. Your verdict judges the same requirement both met and unmet:",
    ...conflicts.map((c) => conflictLine(c, criteriaText, inventory)),
    "A requirement has one meaning. Its verbatim text above governs: a criterion's wording cannot add obligations the requirement does not state, and choices the requirement leaves open belong to the implementation. Re-judge each requirement against its verbatim text and the behaviour you observed.",
    "If the judgements concern the same behaviour, inputs and conditions, restate the verdict so the requirement has one judgement under every criterion that cites it, and withdraw any finding whose expectation no requirement text states.",
    `If they concern genuinely different behaviour, inputs or conditions, keep them and add "distinctions": [{"requirement": "S-...", "criteria": [<every criterion in the conflict>], "difference": "<the concrete input or condition that differs, at least ${MIN_DISTINCTION_CHARS} characters>"}].`,
    "Reply with your complete, final JSON verdict (verdict, summary, criteria with their \"requirements\" maps, findings).",
  ].join("\n");
}

/** Bounded note for later rounds: the most recent settled requirement judgements, so a later review does not silently reverse them. */
export function consistencyNote(records: ReadonlyArray<{ round: number; requirementConsistency?: RequirementConsistency }>, limit = 8): string {
  const lines = records.flatMap((r) => (r.requirementConsistency?.settled ?? []).map((s) =>
    `- round ${r.round}: ${s.requirement} (criteria ${s.criteria.join(", ")}) ${s.judgement === "distinct" ? `judged differently by stated condition: ${s.difference}` : `judged ${s.judgement} under every criterion`}`));
  if (!lines.length) return "";
  return `\n\nEarlier rounds reconciled these requirement judgements after the same requirement had been judged both met and unmet. Judge each requirement once against its verbatim text; keep these judgements unless the code changed the behaviour they observed:\n${lines.slice(-limit).join("\n")}`;
}
