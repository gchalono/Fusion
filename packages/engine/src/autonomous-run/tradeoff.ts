/*
FNXC:AutonomousRunTradeoff 2026-12-21-01:20:
Operator requirement: a TRADEOFF_REQUIRED outcome, distinct from ordinary failure, for when one requirement cannot reasonably be satisfied without compromising another.
The candidate is preserved and the operator gets the conflicting criteria, reproducible evidence, alternative implementations and a recommended resolution.
Motivation (Assignment 4b, parse run 3): a fix close to the maintainers' was discarded as "unapproved" because preserving a degenerate all-fill behavior conflicted with removing the backtracking, a trade-off the maintainers themselves accepted.

Pattern adapted from LangGraph's interrupt()/Command(resume=...) (MIT; langgraph/types.py):
- an interrupt carries a payload for the human, a deterministic id and a JSON response schema;
- the resume value is validated against that schema before anything is saved, so an invalid answer can simply be given again;
- execution resumes from the persisted checkpoint (here state.json phases) with the decision recorded in state.
A conflict claimed by the coder must be confirmed by an independent reviewer before it can stop the run, so a claim cannot be used to skip work.
*/
import { createHash } from "node:crypto";

export interface TradeoffAlternative {
  id: string;
  description: string;
  /** Acceptance-criterion ids (1-based) this alternative satisfies / violates. */
  satisfies: number[];
  violates: number[];
  consequences: string;
}

export interface TradeoffClaim {
  conflictingCriteria: number[];
  description: string;
  /** Reproducible evidence: commands with observed output, counterexamples, measurements. */
  evidence: string[];
  alternatives: TradeoffAlternative[];
  recommendation: { alternative: string; rationale: string };
  /** Alternative the current candidate implements. */
  implemented?: string;
}

export interface TradeoffReport extends TradeoffClaim {
  id: string;
  raisedBy: "coder" | "reviewer";
  /** Criterion texts for conflictingCriteria, resolved by the controller. */
  criteriaText: Record<number, string>;
  /** Independent confirmation (reviewer's assessment) when the coder raised it. */
  confirmation?: string;
  /** Preserved candidate: committed on the local run branch; patch file for inspection. */
  candidatePatch?: string;
  /** Local commit on the run branch holding the preserved candidate. */
  candidateCommit?: string;
  differential?: string;
}

export interface OperatorDecision {
  interruptId: string;
  /** An alternative id, or "reject". */
  choice: string;
  note?: string;
  /** Extra permitted behavioral changes the operator authorises for the differential spec. */
  permitted?: Array<{ id: string; reason: string; when: string }>;
  decidedAt: string;
}

export interface PendingInterrupt {
  id: string;
  kind: "tradeoff";
  payload: TradeoffReport;
  responseSchema: Record<string, unknown>;
  createdAt: string;
}

const ids = (value: unknown): number[] => (Array.isArray(value) ? value.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Parse a conflict/trade-off object from model JSON. Returns undefined unless it is a real trade-off: >= 2 conflicting criteria and >= 2 alternatives. */
export function parseTradeoffClaim(raw: unknown, criteriaCount: number): TradeoffClaim | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const inRange = (n: number) => n <= criteriaCount;
  const conflictingCriteria = [...new Set(ids(r.conflictingCriteria).filter(inRange))];
  // An alternative may only trade off the criteria named as conflicting; any other id is dropped so a decision can never relax an unrelated criterion.
  const inConflict = (n: number) => conflictingCriteria.includes(n);
  const alternatives: TradeoffAlternative[] = (Array.isArray(r.alternatives) ? r.alternatives : [])
    .map((a, i) => {
      const alt = (a ?? {}) as Record<string, unknown>;
      return { id: text(alt.id) || String.fromCharCode(65 + i), description: text(alt.description), satisfies: ids(alt.satisfies).filter(inConflict), violates: ids(alt.violates).filter(inConflict), consequences: text(alt.consequences) };
    })
    .filter((a) => a.description);
  const description = text(r.description);
  if (conflictingCriteria.length < 2 || alternatives.length < 2 || !description) return undefined;
  if (new Set(alternatives.map((a) => a.id)).size !== alternatives.length) return undefined;
  const rec = (r.recommendation ?? {}) as Record<string, unknown>;
  const recommended = text(rec.alternative);
  return {
    conflictingCriteria,
    description,
    evidence: Array.isArray(r.evidence) ? r.evidence.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).filter(Boolean) : [],
    alternatives,
    recommendation: { alternative: alternatives.some((a) => a.id === recommended) ? recommended : alternatives[0]!.id, rationale: text(rec.rationale) },
    implemented: alternatives.some((a) => a.id === text(r.implemented)) ? text(r.implemented) : undefined,
  };
}

/** Deterministic interrupt id (LangGraph derives it from namespace + interrupt index). */
export function interruptId(runId: string, sequence: number): string {
  return createHash("sha256").update(`${runId}:tradeoff:${sequence}`).digest("hex").slice(0, 12);
}

export function decisionSchema(report: TradeoffReport): Record<string, unknown> {
  return {
    type: "object",
    required: ["choice"],
    additionalProperties: false,
    properties: {
      interruptId: { const: report.id, description: "Optional; when given it must match the pending interrupt." },
      choice: { enum: [...report.alternatives.map((a) => a.id), "reject"], description: "Alternative to implement, or reject to end the run as failed." },
      note: { type: "string", description: "Optional guidance passed to the coder and reviewer." },
      permitted: { type: "array", description: "Optional permitted behavioral changes to add to the differential spec.", items: { type: "object", required: ["id", "reason", "when"], properties: { id: { type: "string" }, reason: { type: "string" }, when: { type: "string" } } } },
    },
  };
}

/** Validate a decision against the pending interrupt. Throws (and nothing is saved) when invalid. */
export function validateDecision(pending: PendingInterrupt, raw: unknown, now = new Date()): OperatorDecision {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("decision must be a JSON object like {\"choice\": \"A\", \"note\": \"...\"}");
  const r = raw as Record<string, unknown>;
  const allowed = ["choice", "note", "permitted", "interruptId"];
  const extra = Object.keys(r).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`unknown decision field(s): ${extra.join(", ")}`);
  // A decision prepared for one interrupt must not silently answer another (LangGraph keys resume values by interrupt id).
  if (r.interruptId !== undefined && r.interruptId !== pending.id) throw new Error(`decision is for interrupt ${String(r.interruptId)}, but the run is waiting on ${pending.id}`);
  const choices = [...pending.payload.alternatives.map((a) => a.id), "reject"];
  if (typeof r.choice !== "string" || !choices.includes(r.choice)) throw new Error(`"choice" must be one of: ${choices.join(", ")}`);
  if (r.note !== undefined && typeof r.note !== "string") throw new Error("\"note\" must be a string");
  let permitted: OperatorDecision["permitted"];
  if (r.permitted !== undefined) {
    if (!Array.isArray(r.permitted)) throw new Error("\"permitted\" must be an array");
    permitted = r.permitted.map((p, i) => {
      const rule = (p ?? {}) as Record<string, unknown>;
      if (typeof rule.id !== "string" || typeof rule.reason !== "string" || typeof rule.when !== "string" || !rule.when.trim()) throw new Error(`permitted[${i}] needs string id, reason and a non-empty when`);
      return { id: rule.id, reason: rule.reason, when: rule.when };
    });
  }
  return { interruptId: pending.id, choice: r.choice, note: typeof r.note === "string" ? r.note : undefined, permitted, decidedAt: now.toISOString() };
}

export function renderTradeoff(report: TradeoffReport, resumeHint: string): string {
  const lines = [
    `# Decision required: requirement conflict \`${report.id}\``,
    "",
    `Raised by the ${report.raisedBy}${report.confirmation ? "; independently confirmed by the reviewer" : ""}.`,
    "",
    "## Conflicting requirements",
    "",
    ...report.conflictingCriteria.map((id) => `- **Criterion ${id}:** ${report.criteriaText[id] ?? "(unknown)"}`),
    "",
    "## Why they conflict",
    "",
    report.description,
    "",
  ];
  if (report.confirmation) lines.push("## Independent confirmation", "", report.confirmation, "");
  lines.push("## Evidence (reproducible)", "", ...(report.evidence.length ? report.evidence.map((e) => `- ${e}`) : ["- (none given)"]), "");
  if (report.differential) lines.push("Latest behavioral differential:", "", "```", report.differential, "```", "");
  lines.push("## Alternatives", "", "| Id | Alternative | Satisfies | Violates | Consequences |", "|---|---|---|---|---|");
  for (const alt of report.alternatives) {
    const mark = alt.id === report.implemented ? " (preserved candidate)" : "";
    lines.push(`| ${alt.id}${mark} | ${alt.description.replace(/\|/g, "\\|")} | ${alt.satisfies.join(", ") || "-"} | ${alt.violates.join(", ") || "-"} | ${alt.consequences.replace(/\|/g, "\\|")} |`);
  }
  lines.push("", "## Recommended resolution", "", `**${report.recommendation.alternative}**: ${report.recommendation.rationale || "(no rationale given)"}`, "");
  if (report.candidatePatch) lines.push(`Preserved candidate: ${report.candidateCommit ? `commit \`${report.candidateCommit.slice(0, 12)}\`` : "committed"} (local ref \`refs/fusion/candidates/${report.id}\`, not pushed); patch at \`${report.candidatePatch}\`.`, "");
  lines.push("## How to decide", "", "Resume the run with a decision (validated before anything is saved):", "", "```bash", resumeHint, "```", "");
  return lines.join("\n");
}

/** Text added to the assignment so every later agent (fresh coder, reviewers) sees the operator's ruling. */
export function decisionAmendment(report: TradeoffReport, decision: OperatorDecision): string {
  const alt = report.alternatives.find((a) => a.id === decision.choice);
  return [
    `Operator decision on requirement conflict ${report.id}: implement alternative ${decision.choice}${alt ? ` — ${alt.description}` : ""}.`,
    alt?.violates.length ? `The operator accepts that this does not fully satisfy criterion ${alt.violates.join(", ")} in the way described: ${alt.consequences}` : "",
    decision.note ? `Operator note: ${decision.note}` : "",
  ].filter(Boolean).join("\n");
}
