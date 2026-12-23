/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:50:
 * Claude-2 independent planning audit after live M1 run 51236857612 ("planner did not provide a usable plan after one correction: limit the plan to 24 distinct, concrete review obligations; retain every operator requirement").
 * Credential-free fixtures that tell complete plans apart from plans that only look compliant.
 * Every synthetic requirement carries a unique witness (an exact observable: route, status, field); an obligation covers a requirement only if it names that witness.
 * The oracle is deliberately independent of the production gate, so a fix cannot pass by compressing, merging or discarding substantive requirements.
 */
import { STANDARD_CRITERIA } from "../../prompts.js";

export interface SpecRequirement { id: string; witness: string; text: string }

/** `count` independently testable requirements, each with a unique observable witness. */
export function atomicSpec(count: number): SpecRequirement[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(3, "0");
    const witness = `W${n}`;
    return { id: `R-${n}`, witness, text: `Requirement ${witness}: GET /r/${n} returns status ${200 + (i % 50)} with field f${n}` };
  });
}

export const specText = (spec: readonly SpecRequirement[]) => spec.map((r) => `- ${r.text}`).join("\n");

/** One obligation per requirement, naming its witness: the complete plan the prompt asks for. */
export const oneObligationPerRequirement = (spec: readonly SpecRequirement[]) => spec.map((r) => `${r.witness}: GET /r/${r.id.slice(2)} is verified by a test asserting its status and field`);

/** Wrap planner obligations as parsePlan does (planner items, then the controller's standard criteria). */
export function planWith(obligations: readonly string[]) {
  return { title: "Implement spec", steps: ["implement"], files: ["src/app.js"], acceptanceCriteria: [...obligations, ...STANDARD_CRITERIA] };
}

const WITNESS = /\bW\d{3}\b/g;

/**
 * Independent coverage oracle: which requirements no obligation names, which obligations name none (unverifiable),
 * and which name more than `maxPerObligation` (merged so broadly that one met/unmet verdict cannot attribute failures).
 */
export function coverage(spec: readonly SpecRequirement[], obligations: readonly string[], maxPerObligation = 3) {
  const named = obligations.map((o) => new Set(o.match(WITNESS) ?? []));
  const covered = new Set(named.flatMap((s) => [...s]));
  return {
    missing: spec.filter((r) => !covered.has(r.witness)).map((r) => r.id),
    unverifiable: obligations.filter((_, i) => named[i]!.size === 0),
    overBroad: obligations.filter((_, i) => named[i]!.size > maxPerObligation),
  };
}

export const complete = (c: ReturnType<typeof coverage>) => !c.missing.length && !c.unverifiable.length && !c.overBroad.length;
