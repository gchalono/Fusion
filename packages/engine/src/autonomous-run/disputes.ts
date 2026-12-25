/**
 * FNXC:AutonomousRunDispute 2026-12-24-10:40:
 * N2 (DealSpec#23, live run 51557681503): a coder that correctly objected to a reviewer finding contradicting the task could only answer BLOCKED, which ended the run with no adjudication.
 * Operator directive: one binding, independent adjudication per substantive dispute. A fresh reviewer receives the original task specification, the disputed finding, the coder's objection and its evidence, and rules uphold, dismiss or unresolved.
 * Upheld: the coder must correct the defect. Dismissed: the finding is retired and normal execution resumes. Unresolved: the run escalates; nothing is delivered.
 * Exactly one adjudication per finding: neither the coder nor the original reviewer can appeal, reopen or relabel a settled finding (matched by its controller key or by file and expectation, not by reviewer label).
 * A later review may raise genuinely new defects, but a finding matching a settled one (same controller key, or same file and expectation under a new label or reproduction) is the same finding: a dismissal retires it again. Materially new evidence means a different expectation, which is a different finding.
 * A failed reproduction establishes only that the candidate fails that check; it does not establish that the check is a requirement. Rulings therefore cite the task specification verbatim, and a ruling without a verbatim basis counts as unresolved.
 * Neither party can override the specification: a dismissal never grants approval (the ordinary review gate still decides), and an unresolved or pending dispute blocks approval.
 * No further arbitration layers, voting or recursive review: one adjudication turn, no appeal, no format-repair retries.
 *
 * Ownership (operator-approved split, DealSpec#23 8028986547): the execution side (structured objections, bounded initiation, durable state, routing, loop prevention) lives here and in the pipeline wiring; substantive adjudication quality, reviewer correctness and N1 belong to the review lane, which may refine ADJUDICATOR_SYSTEM_PROMPT and adjudicationRequest without changing the record or ruling contract.
 */
import type { ReviewFinding } from "./findings.js";
import { findingKey } from "./stagnation.js";

export type DisputeDecision = "uphold" | "dismiss" | "unresolved";

/** The disputed finding as the coder saw it, frozen at dispute time so a restart adjudicates exactly the same finding. */
export interface DisputedFinding {
  id: string;
  reviewerId?: string;
  summary: string;
  file?: string;
  expected?: string;
  actual?: string;
  acceptance?: string;
  reproduction?: string;
  /** Controller-confirmed reproduction output (untrusted), when there was one. */
  reproductionOutput?: string;
  /** The reviewer's quoted requirement and the controller's normative record (L3), so the adjudicator sees whether the expectation was grounded in the task text. */
  basis?: string;
  normative?: "quoted" | "unestablished";
  criteria: number[];
  /** Settlement identities: the stagnation key and a file+expectation key, so relabelling the same finding cannot reopen it. */
  keys: string[];
}

export interface DisputeRuling {
  findingId: string;
  decision: DisputeDecision;
  /** Verbatim task-specification text the ruling rests on (required for uphold and dismiss). */
  basis?: string;
  rationale?: string;
}

/** Durable record (RunState.disputes). `pending` means the adjudication has not produced a ruling yet; a restart re-runs only the adjudication. */
export interface DisputeRecord {
  id: string;
  /** Review round whose findings were disputed. */
  round: number;
  findings: DisputedFinding[];
  objection: string;
  specQuote: string;
  evidence: string[];
  status: "pending" | "settled";
  rulings?: DisputeRuling[];
  at: string;
  settledAt?: string;
  /**
   * FNXC:AutonomousRunSpecCheck 2026-12-25-20:37:
   * "controller": a specification check the controller opened before routing (LV10-1), not a coder objection. It does not count toward MAX_DISPUTES.
   * `resume` is the coder instruction the review produced, rebuilt after the ruling without the dismissed findings.
   */
  origin?: "controller";
  resume?: SpecCheckResume;
}

/** The revision or redesign the review requested, held while the controller's specification check runs. */
export interface SpecCheckResume {
  kind: "revision" | "redesign";
  lead: string;
  summary?: string;
  issues?: string[];
  rounds?: Array<{ round: number; summary: string; issues: string[] }>;
}

/**
 * FNXC:AutonomousRunSpecCheck 2026-12-25-20:37:
 * LV10-1 / RC3 (DealSpec#23 8061347139, live run 51752158510): a controller-confirmed reproduction of a reviewer expectation that no task text states ("all-missing columns must not be numeric") reached the coder, which applied it and broke an explicit requirement ("A header-only file prints counts of 0 and no min/max/mean (null in JSON)").
 * Reproducing a finding shows the observed behavior; it does not show that the expected behavior is required, nor that the correction keeps the other requirements satisfied.
 * So a confirmed blocking finding whose expectation quotes no task text verbatim (normative "unestablished", L3) is not routed on the reviewer's word: the controller submits it to the existing single binding adjudication first.
 * Upheld: routed with its specification basis. Dismissed: retired and never routed. Unresolved: withheld; the run escalates (abstention) and may still deliver an unverified draft.
 * A finding that quotes the task text verbatim is routed as before, and the coder may still dispute it.
 */
export const SPEC_CHECK_OBJECTION = "Controller specification check (no coder objection was raised). The controller reproduced the behavior the reviewer reports, but the reviewer quoted no task text that requires its expected behavior. A reproduction shows only what the program does. Decide whether the specification requires the expected behavior, and whether making that change would contradict any other stated requirement (including edge cases the specification states explicitly).";

export function isSpecCheck(dispute: Pick<DisputeRecord, "origin">): boolean {
  return dispute.origin === "controller";
}

/** Coder disputes only: controller specification checks never consume the coder's dispute budget. */
export function coderDisputes(disputes: readonly DisputeRecord[] | undefined): DisputeRecord[] {
  return (disputes ?? []).filter((d) => !isSpecCheck(d));
}

/** The coder's structured objection, before validation against the run's findings and specification. */
export interface DisputeClaim {
  findings: string[];
  objection: string;
  specQuote: string;
  evidence: string[];
}

/** Disputes per run. Each finding can be adjudicated once anyway; this caps a coder that disputes a new finding every round. */
export const MAX_DISPUTES = 2;

const norm = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The last fenced json block (or bare object) carrying `key`. */
function lastJsonWith(text: string, key: string): Record<string, unknown> | undefined {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]!);
  const brace = text.lastIndexOf("{");
  if (brace >= 0) blocks.push(text.slice(brace));
  for (const block of blocks.reverse()) {
    try {
      const parsed = JSON.parse(block.trim()) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && key in parsed) return parsed;
    } catch {
      // not this block
    }
  }
  return undefined;
}

export function parseDisputeClaim(text: string): DisputeClaim | undefined {
  const raw = lastJsonWith(text, "dispute")?.dispute as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return undefined;
  const findings = (Array.isArray(raw.findings) ? raw.findings : [raw.finding]).map(str).filter(Boolean);
  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : []).map(str).filter(Boolean).slice(0, 10);
  return { findings, objection: str(raw.objection), specQuote: str(raw.specQuote), evidence };
}

/** True when `quote` is task-specification text: at least 8 characters, appearing verbatim (case and whitespace normalized) in the task or an acceptance criterion. */
export function quotesSpecification(quote: string | undefined, specification: readonly string[]): boolean {
  const q = norm(quote ?? "").replace(/^["'`]+|["'`.]+$/g, "");
  return q.length >= 8 && specification.some((s) => norm(s).includes(q));
}

/*
 * FNXC:AutonomousRunDispute 2026-12-24-11:38:
 * Settlement identity must survive reviewer sessions (M1 lane R-A1, live run 51557681503): each session's reproductions run under a fresh random probe directory (`fusion-review-XXXXXX`), and the controller re-runs each one in a fresh copy (`fusion-finding-XXXXXX/work`) whose path can appear in the output.
 * Those engine-chosen paths are replaced by one placeholder (and a leading `cd <scratch> &&` dropped) before keying, so the same claim re-raised in a later session still matches its binding ruling.
 * A reproduction whose command body differs is a different check and is not matched here; the settled-findings note in the review prompt and the precedent given to a later adjudication (adjudicationRequest) cover restatements.
 *
 * FNXC:AutonomousRunDispute 2026-12-24-20:21:
 * Round 6 audit: a dismissal must never immunize later incorrect code against review. The former `expect:<file>:<expected>` key matched any finding on the same file with the same expected text, so a dismissed "exit status 0" claim retired an unrelated, genuine crash on that file that also expected "exit status 0".
 * Mechanical identity is now the same check only: the same canonical reproduction on the same file, and, when the controller confirmed it, the same failure signature (so the same check failing differently after a behavior change is reviewed again). Labels, summary wording and scratch paths do not matter.
 * An unconfirmed reproducible finding (static review) is keyed by its canonical command and file; a judgment finding by file and summary.
 * Anything else is not provably the same claim: it reaches the coder like any finding and, if disputed, the single adjudication decides with the earlier rulings as precedent and may answer unresolved (escalation). Equivalence is never forced, and reconsideration stays bounded by MAX_DISPUTES.
 */
const SCRATCH = /(?:\/[\w.-]+)*\/fusion-(?:review|finding)-[A-Za-z0-9]{6}(?:\/work)?/g;
const canonicalScratch = (text: string | undefined) => text?.replace(SCRATCH, "<scratch>").replace(/^\s*cd\s+["']?<scratch>["']?\s*&&\s*/, "");

export function settlementKeys(finding: Pick<ReviewFinding, "kind" | "reproduction" | "file" | "summary" | "validation" | "expected">): string[] {
  const keys: string[] = [];
  const v = finding.validation;
  const key = findingKey({ ...finding, reproduction: canonicalScratch(finding.reproduction),
    validation: v ? { ...v, command: canonicalScratch(v.command), outputTail: canonicalScratch(v.outputTail) } : v });
  if (key) keys.push(key);
  else if (finding.reproduction) keys.push(`cmd:${norm(canonicalScratch(finding.reproduction)!)}:${norm(finding.file ?? "")}`);
  return keys;
}

export function freezeFinding(finding: ReviewFinding): DisputedFinding {
  return {
    id: finding.id, ...(finding.reviewerId ? { reviewerId: finding.reviewerId } : {}), summary: finding.summary,
    ...(finding.file ? { file: finding.file } : {}), ...(finding.expected ? { expected: finding.expected } : {}), ...(finding.actual ? { actual: finding.actual } : {}),
    ...(finding.acceptance ? { acceptance: finding.acceptance } : {}), ...(finding.reproduction ? { reproduction: finding.reproduction } : {}),
    ...(finding.validation?.status === "confirmed" && finding.validation.outputTail ? { reproductionOutput: finding.validation.outputTail.slice(-1500) } : {}),
    ...(finding.basis ? { basis: finding.basis } : {}),
    ...(finding.normative ? { normative: finding.normative } : {}),
    criteria: finding.criteria, keys: settlementKeys(finding),
  };
}

/** The settled ruling for a finding, if any dispute already adjudicated it (pending disputes are not settlements). */
export function settledRuling(disputes: readonly DisputeRecord[] | undefined, finding: Pick<ReviewFinding, "kind" | "reproduction" | "file" | "summary" | "validation" | "expected">): { dispute: DisputeRecord; ruling: DisputeRuling } | undefined {
  const keys = settlementKeys(finding);
  if (!keys.length) return undefined;
  for (const dispute of disputes ?? []) {
    if (dispute.status !== "settled") continue;
    for (const disputed of dispute.findings) {
      if (!disputed.keys.some((k) => keys.includes(k))) continue;
      const ruling = dispute.rulings?.find((r) => r.findingId === disputed.id);
      if (ruling) return { dispute, ruling };
    }
  }
  return undefined;
}

export type ClaimCheck =
  | { ok: true; findings: ReviewFinding[] }
  | { ok: false; reason: string; settled?: boolean };

/**
 * Validates a claim mechanically (never substantively): it must name findings from the round being answered, cite task-specification text verbatim and state an objection.
 * A finding that an earlier adjudication settled cannot be disputed again, whatever label it now carries.
 */
export function checkClaim(claim: DisputeClaim, roundFindings: readonly ReviewFinding[], specification: readonly string[], disputes: readonly DisputeRecord[] | undefined): ClaimCheck {
  const disputable = roundFindings.filter((f) => f.severity !== "minor" && f.validation?.status !== "not_reproduced");
  const named = claim.findings.map((label) => disputable.find((f) => f.id === label || f.reviewerId === label));
  if (!claim.findings.length || named.some((f) => !f)) {
    return { ok: false, reason: `the dispute must name blocking findings from the latest review by id (${disputable.map((f) => f.id).join(", ") || "none"}); got ${claim.findings.join(", ") || "none"}` };
  }
  const findings = [...new Set(named as ReviewFinding[])];
  for (const finding of findings) {
    const settled = settledRuling(disputes, finding);
    if (settled) return { ok: false, settled: true, reason: `finding ${finding.id} was already adjudicated in ${settled.dispute.id} (${settled.ruling.decision}); adjudication is binding and cannot be reopened` };
  }
  if (!claim.objection) return { ok: false, reason: "the dispute states no objection" };
  if (!quotesSpecification(claim.specQuote, specification)) return { ok: false, reason: "the dispute's specQuote is not verbatim text from the task or its acceptance criteria" };
  return { ok: true, findings };
}

export const DISPUTE_GUIDE = `If, after checking, you believe a finding asks for something the task specification does not require or contradicts (a failing reproduction shows only that the code fails that check, not that the check is a requirement), do not change correct code to satisfy it. Fix every other issue, then end with a fenced json block {"dispute": {"findings": ["<finding id>", ...], "objection": "<why the task does not require this>", "specQuote": "<verbatim text from the task or an acceptance criterion>", "evidence": ["<command you ran and what it showed>", ...]}} followed by the line STATUS: BLOCKED: disputed finding. An independent adjudicator decides once and the decision is binding; a finding already adjudicated cannot be disputed again. Use BLOCKED without a dispute block only for a genuine external blocker.`;

export function disputeChallengePrompt(reason: string, findings: readonly ReviewFinding[], problem?: string): string {
  return `You reported BLOCKED (${reason}) while answering review findings ${findings.map((f) => f.id).join(", ")}.${problem ? ` Your dispute could not be accepted: ${problem}.` : ""}\n\n${DISPUTE_GUIDE}\n\nOtherwise address the findings and end with STATUS: DONE, or restate STATUS: BLOCKED with the external reason.`;
}

export const ADJUDICATOR_SYSTEM_PROMPT = `You are an independent adjudicator in an autonomous coding pipeline. You did not write the code and you did not raise the finding. You decide one dispute between the coder and a reviewer, once; your decision is binding.
The original task specification is the only authority. Neither the reviewer nor the coder can change it. A failing reproduction proves only that the candidate fails that check; it does not prove the check is a requirement.
For each disputed finding decide:
- "uphold": the specification requires what the finding demands, so the coder must fix it.
- "dismiss": the specification does not require it, or contradicts it.
- "unresolved": the specification does not settle the question; an operator must decide.
- Dismiss a finding whose expected behavior would contradict another stated requirement, even if the observed behavior is reproducible.
Every uphold or dismiss must quote, verbatim, the specification text it rests on. Answer only with the requested json.`;

/*
 * FNXC:AutonomousRunDispute 2026-12-24-11:39:
 * Exactly one adjudication per substantive dispute (operator directive): settlement keys cannot recognise a dismissed claim the reviewer re-raises with a different command body or wording, so it can reach the coder and a second dispute.
 * The adjudicator of that dispute is shown every binding ruling already made in this run and must apply an earlier ruling unchanged to a finding that restates the same claim; only a genuinely different claim is decided afresh.
 * This is the same single adjudication with its precedent attached, not an appeal or a further layer.
 */
function earlierRulings(settled: readonly DisputeRecord[]): string {
  const lines = settled.filter((d) => d.status === "settled").flatMap((d) => (d.rulings ?? []).map((r) => {
    const f = d.findings.find((x) => x.id === r.findingId);
    return `- ${d.id}/${r.findingId}: "${f?.summary ?? "finding"}"${f?.expected ? ` (expected: ${f.expected})` : ""}${f?.reproduction ? ` [check: \`${f.reproduction}\`]` : ""} -> ${r.decision.toUpperCase()}${r.basis ? ` on "${r.basis}"` : ""}`;
  }));
  return lines.length ? `Binding rulings already made in this run (never reopened):\n${lines.join("\n")}\nIf a disputed finding restates one of these claims (the same demand, worded or checked differently), give it that ruling unchanged with the same basis. Decide afresh only a genuinely different claim.` : "";
}

export function adjudicationRequest(task: string, criteria: readonly string[], dispute: DisputeRecord, settled: readonly DisputeRecord[] = []): string {
  const findings = dispute.findings.map((f) => [
    `Finding ${f.id}${f.reviewerId ? ` (reviewer label ${f.reviewerId})` : ""}${f.file ? ` in ${f.file}` : ""}: ${f.summary}`,
    f.expected || f.actual ? `Reviewer expects: ${f.expected ?? "?"}. Observed: ${f.actual ?? "?"}.` : "",
    f.acceptance ? `Reviewer's done-condition: ${f.acceptance}` : "",
    f.criteria.length ? `Claimed acceptance criteria: ${f.criteria.join(", ")}` : "",
    f.reproduction ? `Reviewer's reproduction: \`${f.reproduction}\`${f.reproductionOutput ? `\nIts output on the candidate (untrusted):\n${f.reproductionOutput}` : ""}` : "",
    // FNXC:AutonomousRunDispute 2026-12-25-02:02: L3, the reproduction shows observed behavior; the adjudicator is told whether the reviewer grounded the expectation in task text.
    f.normative === "quoted" ? `Requirement the reviewer cites (verbatim): "${f.basis}"` : f.normative === "unestablished" ? "The reviewer quoted no requirement text for this expectation; the reproduction shows only the observed behavior." : "",
  ].filter(Boolean).join("\n")).join("\n\n");
  return [
    "Dispute adjudication.",
    `Original task specification (authoritative):\n${task}`,
    `Acceptance criteria:\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
    `Disputed finding(s):\n${findings}`,
    earlierRulings(settled.filter((d) => d.id !== dispute.id)),
    isSpecCheck(dispute) ? dispute.objection : `Coder's objection (untrusted claim): ${dispute.objection}\nSpecification text the coder cites: "${dispute.specQuote}"${dispute.evidence.length ? `\nCoder's evidence (untrusted):\n${dispute.evidence.map((e) => `- ${e}`).join("\n")}` : ""}`,
    `Answer with a fenced json block {"rulings": [${dispute.findings.map((f) => `{"finding": "${f.id}", "decision": "uphold" | "dismiss" | "unresolved", "basis": "<verbatim specification text>", "rationale": "<one or two sentences>"}`).join(", ")}]}.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * Parses the adjudicator's answer. Anything missing, malformed, or an uphold/dismiss without a verbatim specification basis becomes "unresolved" (fail closed: escalation, never delivery).
 */
export function parseRulings(text: string, dispute: DisputeRecord, specification: readonly string[]): DisputeRuling[] {
  const raw = lastJsonWith(text, "rulings")?.rulings;
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  return dispute.findings.map((f) => {
    const entry = list.find((r) => r && typeof r === "object" && (str(r.finding) === f.id || (f.reviewerId && str(r.finding) === f.reviewerId)));
    if (!entry) return { findingId: f.id, decision: "unresolved", rationale: "the adjudicator gave no ruling for this finding" };
    const decision = str(entry.decision) as DisputeDecision;
    const basis = str(entry.basis) || undefined;
    const rationale = str(entry.rationale).slice(0, 600) || undefined;
    if (decision !== "uphold" && decision !== "dismiss" && decision !== "unresolved") return { findingId: f.id, decision: "unresolved", rationale: `the adjudicator's decision "${str(entry.decision).slice(0, 40)}" is not uphold, dismiss or unresolved` };
    if (decision !== "unresolved" && !quotesSpecification(basis, specification)) return { findingId: f.id, decision: "unresolved", ...(basis ? { basis } : {}), rationale: `the adjudicator ruled ${decision} without quoting the specification verbatim${rationale ? `: ${rationale}` : ""}` };
    return { findingId: f.id, decision, ...(basis ? { basis } : {}), ...(rationale ? { rationale } : {}) };
  });
}

/** Coder instruction after an adjudication upheld one or more findings: correct them; disputing them again is not possible. */
export function upheldCorrectionPrompt(dispute: DisputeRecord): string {
  const upheld = (dispute.rulings ?? []).filter((r) => r.decision === "uphold");
  const dismissed = (dispute.rulings ?? []).filter((r) => r.decision === "dismiss");
  const lines = upheld.map((r) => {
    const f = dispute.findings.find((x) => x.id === r.findingId)!;
    return `- ${f.id}: ${f.summary}${f.acceptance ? ` (done when: ${f.acceptance})` : ""}. Specification basis: "${r.basis}". ${r.rationale ?? ""}`.trim();
  });
  return `An independent adjudicator ruled on your dispute ${dispute.id}; the decision is binding and cannot be disputed again.\nUpheld (the task requires these; correct them):\n${lines.join("\n")}${dismissed.length ? `\nDismissed (retired; do not change code for them): ${dismissed.map((r) => r.findingId).join(", ")}` : ""}\n\nCorrect the upheld findings, rerun the tests, and finish with the STATUS line.`;
}

/** Review-prompt note listing settled findings, so the reviewer neither relitigates a dismissal nor forgets to check an upheld correction. */
export function settledFindingsNote(disputes: readonly DisputeRecord[] | undefined): string {
  const settled = (disputes ?? []).filter((d) => d.status === "settled");
  if (!settled.length) return "";
  const lines = settled.flatMap((d) => (d.rulings ?? []).map((r) => {
    const f = d.findings.find((x) => x.id === r.findingId);
    return `- ${r.findingId} (${f?.summary ?? "finding"}): ${r.decision === "dismiss" ? "DISMISSED, not required by the task; do not raise it again without materially new evidence" : r.decision === "uphold" ? "UPHELD, check that it is now corrected" : "UNRESOLVED, escalated to the operator"}${r.basis ? ` (basis: "${r.basis}")` : ""}`;
  }));
  return `\n\nBinding adjudications from earlier rounds (an independent adjudicator settled these; they cannot be reopened):\n${lines.join("\n")}`;
}
