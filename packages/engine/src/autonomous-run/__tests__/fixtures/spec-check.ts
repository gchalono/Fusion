/**
 * FNXC:AutonomousRunSpecCheck 2026-12-25-20:44:
 * LV10-1: before routing, the controller submits confirmed findings whose expectation quotes no task text to the single binding adjudication (a "Controller specification check").
 * Scripted harnesses whose subject is something else (routing, re-checks, stagnation, disputes) answer that check as a correct adjudicator would for their genuine defects: uphold, citing the task's own first line verbatim.
 * The check's dismiss and unresolved paths, and its call bound, are tested directly in spec-check.test.ts.
 */
export const SPEC_CHECK_MARKER = "Controller specification check";

/** An uphold ruling for every finding of a controller specification check, or undefined for any other prompt. */
export function upholdSpecCheck(text: string): string | undefined {
  if (!text.startsWith("Dispute adjudication.") || !text.includes(SPEC_CHECK_MARKER)) return undefined;
  const basis = text.match(/Original task specification \(authoritative\):\n([^\n]+)/)?.[1]?.trim() ?? "";
  const ids = [...text.matchAll(/^Finding (\S+?)(?: \(reviewer label [^)]*\))?(?: in \S+)?: /gm)].map((m) => m[1]);
  return "```json\n" + JSON.stringify({ rulings: ids.map((finding) => ({ finding, decision: "uphold", basis, rationale: "the task requires the corrected behavior" })) }) + "\n```";
}
