/**
 * FNXC:AutonomousRunStagnation 2026-12-21-09:33:
 * Repair-loop stagnation detection (operator request): detect repeated findings, identical or materially unchanged patches, oscillating fixes, repeated unsuccessful test outcomes and rounds without measurable progress, and stop with a clear diagnostic instead of spending inference on a loop that is not converging.
 * Detection is pure and evidence-based: patches are compared by the SHA-256 of the diff against the base commit, test failures by a normalized failure signature, findings by a key built from what the controller validated (the reproduction command, or file and summary).
 * A detected stall ends the run as "stalled", which is terminal: resuming would spend more inference on the same loop. It never approves, pushes or retries anything.
 */
import { createHash } from "node:crypto";
import type { ReviewFinding } from "./findings.js";

export type StagnationKind = "unchanged_patch" | "oscillating_patch" | "repeated_test_failure" | "repeated_findings" | "no_progress";

export interface StagnationDiagnostic {
  kind: StagnationKind;
  phase: "repair" | "review";
  /** One-line explanation for events and the report. */
  message: string;
  /** Checkable facts behind the decision (hashes, rounds, commands). */
  evidence: string[];
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const short = (hash: string) => hash.slice(0, 12);

/**
 * A failure signature that ignores what changes between identical failures: durations, timestamps, memory addresses, temp paths and process ids.
 * Two runs of the same failing test produce the same signature; a different failure (another assertion, another test) produces a different one.
 */
export function failureSignature(output: string, exitCode: number | null, timedOut: boolean): string {
  const normalized = output
    .replace(/\[\.\.\. \d+ earlier characters omitted \.\.\.\]/g, "")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<time>")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds)\b/gi, "<duration>")
    .replace(/0x[0-9a-f]+/gi, "<addr>")
    .replace(/(?:\/tmp|\/var\/folders|\/private\/var)\/[^\s'":]+/g, "<tmp>")
    .replace(/\bpid[ =:]\d+/gi, "pid=<n>")
    .replace(/[ \t]+/g, " ")
    .trim();
  return sha(`${timedOut ? "timeout" : `exit:${exitCode}`}\n${normalized}`);
}

/** State after each verification in one repair loop: index 0 is the coder's work before any repair, index i the work after repair turn i. */
export interface RepairAttempt {
  diffSha256: string;
  outcome: "tests" | "differential" | "pass";
  /** failureSignature of the failing verification (tests) or the differential report. */
  signature?: string;
}

/** Consecutive failing verifications with an identical signature that count as repeated (the first failure plus two repairs that did not change it). */
export const REPEATED_FAILURE_LIMIT = 3;

/**
 * One repair turn is not evidence of a loop: the pipeline escalates the coder's reasoning after two failing verifications in a row, and that escalation gets a repair turn before any stall is declared.
 * So every kind needs at least two repair turns (three verifications).
 */
export const MIN_REPAIR_ATTEMPTS = 3;

export function detectRepairStagnation(attempts: readonly RepairAttempt[]): StagnationDiagnostic | undefined {
  const latest = attempts.at(-1);
  if (!latest || latest.outcome === "pass" || attempts.length < MIN_REPAIR_ATTEMPTS) return undefined;
  const previous = attempts.at(-2)!;
  const n = attempts.length - 1;
  // The same patch counts as unchanged only when it also fails the same way: a repair that ran an install, build or codegen changes no tracked file but can move the failure on.
  const sameFailure = (a: RepairAttempt) => a.outcome === latest.outcome && a.signature !== undefined && a.signature === latest.signature;
  if (latest.diffSha256 === previous.diffSha256 && sameFailure(previous)) {
    return { kind: "unchanged_patch", phase: "repair", message: `repair attempt ${n} left the change identical to the previous attempt while verification still fails`, evidence: [`diff sha256 ${short(latest.diffSha256)} before and after repair ${n}`, `failing check: ${latest.outcome}`] };
  }
  const earlier = attempts.slice(0, -2).findIndex((a) => a.diffSha256 === latest.diffSha256 && sameFailure(a));
  if (earlier >= 0) {
    return { kind: "oscillating_patch", phase: "repair", message: `repair attempt ${n} reverted the change to the state of attempt ${earlier} while verification still fails`, evidence: [`diff sha256 ${short(latest.diffSha256)} at attempts ${earlier} and ${n}`, `attempt ${n - 1} had ${short(previous.diffSha256)}`] };
  }
  const tail = attempts.slice(-REPEATED_FAILURE_LIMIT);
  if (tail.length === REPEATED_FAILURE_LIMIT && tail.every(sameFailure)) {
    return { kind: "repeated_test_failure", phase: "repair", message: `the same ${latest.outcome === "tests" ? "verification" : "differential"} failure repeated ${REPEATED_FAILURE_LIMIT} times despite ${REPEATED_FAILURE_LIMIT - 1} different repair attempts`, evidence: [`failure signature ${short(latest.signature!)} at attempts ${n - REPEATED_FAILURE_LIMIT + 1}-${n}`, `diffs ${tail.map((a) => short(a.diffSha256)).join(", ")}`] };
  }
  return undefined;
}

/** What one review round left behind, for the review loop. */
export interface ReviewRoundSnapshot {
  round: number;
  verdict: string;
  diffSha256?: string;
  /** Keys of findings the controller substantiated this round (confirmed or unverified reproductions, judgment grounds). */
  groundKeys: string[];
  /** Unmet acceptance criteria plus substantiated grounds: lower is better. */
  openProblems: number;
}

/**
 * Identity of a finding across rounds, or undefined when it must not count as a repeat.
 * A reproducible finding counts only when the controller confirmed it, keyed by command, file and the normalized output it produced, so a generic command (`npm test`) does not merge different defects.
 * A judgment finding is keyed by file and summary.
 */
export function findingKey(finding: Pick<ReviewFinding, "kind" | "reproduction" | "file" | "summary" | "validation">): string | undefined {
  const norm = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
  if (finding.kind === "reproducible" || finding.reproduction) {
    const v = finding.validation;
    if (v?.status !== "confirmed") return undefined;
    return `repro:${norm(finding.reproduction ?? v.command ?? "")}:${norm(finding.file ?? "")}:${failureSignature(v.outputTail ?? "", v.exitCode ?? null, false).slice(0, 16)}`;
  }
  return `text:${norm(finding.file ?? "")}:${norm(finding.summary)}`;
}

/** Consecutive rounds in which the same substantiated finding must appear to count as repeated (it survived two revisions). */
export const REPEATED_FINDING_ROUNDS = 3;

/**
 * `trend: false` skips repeated_findings and no_progress: the pipeline already answers a flat review trend with one redesign round and a coder escalation, so stagnation only stops the run once those interventions have been tried.
 */
export function detectReviewStagnation(rounds: readonly ReviewRoundSnapshot[], options: { trend?: boolean } = {}): StagnationDiagnostic | undefined {
  const latest = rounds.at(-1);
  if (!latest || latest.verdict === "approve" || rounds.length < 2) return undefined;
  const previous = rounds.at(-2)!;
  if (previous.verdict !== "approve" && latest.diffSha256 && latest.diffSha256 === previous.diffSha256) {
    return { kind: "unchanged_patch", phase: "review", message: `the revision after review round ${previous.round} did not change the patch`, evidence: [`diff sha256 ${short(latest.diffSha256)} in rounds ${previous.round} and ${latest.round}`] };
  }
  const earlier = rounds.slice(0, -2).find((r) => r.diffSha256 && r.diffSha256 === latest.diffSha256);
  if (earlier) {
    return { kind: "oscillating_patch", phase: "review", message: `the revision for round ${latest.round} restored the patch reviewed in round ${earlier.round}`, evidence: [`diff sha256 ${short(latest.diffSha256!)} in rounds ${earlier.round} and ${latest.round}`] };
  }
  const window = rounds.slice(-REPEATED_FINDING_ROUNDS);
  if (options.trend !== false && window.length === REPEATED_FINDING_ROUNDS) {
    const repeated = latest.groundKeys.filter((key) => window.every((r) => r.groundKeys.includes(key)));
    if (repeated.length) {
      return { kind: "repeated_findings", phase: "review", message: `${repeated.length} substantiated finding(s) remained after ${REPEATED_FINDING_ROUNDS - 1} revisions`, evidence: repeated.map((key) => `${key} in rounds ${window.map((r) => r.round).join(", ")}`) };
    }
    if (window.every((r) => r.verdict !== "approve") && window.every((r, i) => i === 0 || r.openProblems >= window[i - 1]!.openProblems)) {
      return { kind: "no_progress", phase: "review", message: `open problems did not decrease over ${REPEATED_FINDING_ROUNDS - 1} revisions (${window.map((r) => r.openProblems).join(" -> ")})`, evidence: window.map((r) => `round ${r.round}: ${r.openProblems} open problem(s)`) };
    }
  }
  return undefined;
}
