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

/*
FNXC:AutonomousRunStagnation 2026-12-21-19:12:
Codex acceptance counterexample: `expected latency 100 ms, actual latency 500/200/150 ms` normalized every number followed by "ms" to <duration>, so three improving repairs had one signature and were stopped as repeated_test_failure.
Numbers on assertion-bearing lines (expected/actual/received/got/assert, ==, <=, ...) are measured values, not noise: they stay in the signature. Everywhere else durations, timestamps, addresses, temp paths and pids are still normalized, so the run's own timing does not defeat repeated-failure detection.
failureMeasurement keeps the failure's shape (those numbers masked) and the measured values, so a loop whose values change without improving is still detected as no_progress (see detectRepairStagnation).
*/
const ASSERTION_LINE = /\b(?:expected|expect|actual|received|got|assert\w*|but was)\b|[=!<>]=|\bto(?:Be|Equal)\w*/i;
const NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;

function normalizeNoise(text: string): string {
  return text
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<time>")
    .replace(/0x[0-9a-f]+/gi, "<addr>")
    .replace(/(?:\/tmp|\/var\/folders|\/private\/var)\/[^\s'":]+/g, "<tmp>")
    .replace(/\bpid[ =:]\d+/gi, "pid=<n>");
}

/** Normalized failure lines; `mask` replaces the measured numbers on assertion lines with <n> (the failure's shape). */
function normalizeFailure(output: string, mask: boolean): { text: string; measured: string[] } {
  const measured: string[] = [];
  const lines = output.replace(/\[\.\.\. \d+ earlier characters omitted \.\.\.\]/g, "").split("\n").map((raw) => {
    const line = normalizeNoise(raw);
    if (ASSERTION_LINE.test(line)) {
      measured.push(line);
      return mask ? line.replace(NUMBER, "<n>") : line;
    }
    return line.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds)\b/gi, "<duration>");
  });
  return { text: lines.join("\n").replace(/[ \t]+/g, " ").trim(), measured };
}

/**
 * A failure signature that ignores what changes between identical failures: durations, timestamps, memory addresses, temp paths and process ids.
 * Two runs of the same failing test produce the same signature; a different failure (another assertion, another test, another measured value) produces a different one.
 */
export function failureSignature(output: string, exitCode: number | null, timedOut: boolean): string {
  return sha(`${timedOut ? "timeout" : `exit:${exitCode}`}\n${normalizeFailure(output, false).text}`);
}

/** The measured objective of a failure: values on its assertion lines and, when they name an expected and an actual value, the total distance between them. */
export interface FailureMeasurement {
  /** Signature of the failure with the measured numbers masked: equal for "the same check, different values". */
  shape: string;
  values: number[];
  /** Sum of |actual - expected| over lines naming both; lower is better. */
  distance?: number;
}

const EXPECTED_VALUE = /\bexpected\b\D{0,40}?(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i;
const ACTUAL_VALUE = /\b(?:actual|received|got|but was)\b\D{0,40}?(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i;

/** Reject overflow and nonzero values rounded all the way to zero by exponent underflow. */
function finiteMeasurement(token: string): number | undefined {
  const value = Number(token);
  if (!Number.isFinite(value)) return undefined;
  const significand = token.split(/[eE]/, 1)[0]!;
  if (value === 0 && /[1-9]/.test(significand)) return undefined;
  return value;
}

/** FNXC:AutonomousRunStagnation 2026-12-21-21:56: distinguish invalid numeric evidence from absence of a measurement. */
export function measureFailure(output: string, exitCode: number | null, timedOut: boolean): FailureMeasurement | "invalid" | undefined {
  const { text, measured } = normalizeFailure(output, true);
  const values: number[] = [];
  for (const line of measured) {
    if (/\b(?:nan|inf|infinity)\b/i.test(line)) return "invalid";
    for (const token of line.match(NUMBER) ?? []) {
      const value = finiteMeasurement(token);
      if (value === undefined) return "invalid";
      if (values.length < 64) values.push(value);
    }
  }
  if (!values.length) return undefined;
  let distance: number | undefined;
  for (const line of measured) {
    const expected = line.match(EXPECTED_VALUE);
    const actual = line.match(ACTUAL_VALUE);
    if (expected && actual) {
      const expectedValue = finiteMeasurement(expected[1]!);
      const actualValue = finiteMeasurement(actual[1]!);
      if (expectedValue === undefined || actualValue === undefined) return "invalid";
      const delta = Math.abs(actualValue - expectedValue);
      if (!Number.isFinite(delta) || !Number.isFinite((distance ?? 0) + delta)) return "invalid";
      distance = (distance ?? 0) + delta;
    }
  }
  return { shape: sha(`${timedOut ? "timeout" : `exit:${exitCode}`}\n${text}`), values, ...(distance !== undefined ? { distance } : {}) };
}

export function failureMeasurement(output: string, exitCode: number | null, timedOut: boolean): FailureMeasurement | undefined {
  const result = measureFailure(output, exitCode, timedOut);
  return result === "invalid" ? undefined : result;
}

/** State after each verification in one repair loop: index 0 is the coder's work before any repair, index i the work after repair turn i. */
export interface RepairAttempt {
  diffSha256: string;
  /** FNXC:AutonomousRunScope 2026-12-23-07:45: "scope" is a post-coder-turn file-scope violation; it shares the repair budget and these stagnation rules, so a repeated violation stops the loop. */
  outcome: "tests" | "differential" | "scope" | "pass";
  /** failureSignature of the failing verification (tests) or the differential report. */
  signature?: string;
  /** failureMeasurement of the failing verification, when it measured something. */
  measurement?: FailureMeasurement;
  invalidMeasurement?: boolean;
}

/**
 * True when the latest repair improved the measured values beyond every earlier attempt in the window: with a named target, the expected/actual distance is a new minimum; without one, the latest step moved the values and every move in the window went the same way (an oscillation is not progress).
 * Without a named target a steadily worsening value cannot be told from an improving one; such a loop is still bounded by the repair limit.
 */
function measuredProgress(window: readonly FailureMeasurement[]): boolean {
  const latest = window.at(-1)!;
  if (window.every((m) => m.distance !== undefined)) return window.slice(0, -1).every((m) => latest.distance! < m.distance!);
  let direction = 0;
  let lastMoved = false;
  for (let i = 1; i < window.length; i++) {
    const [a, b] = [window[i - 1]!.values, window[i]!.values];
    if (a.length !== b.length) return false;
    lastMoved = false;
    for (let k = 0; k < a.length; k++) {
      if (a[k] === b[k]) continue;
      const sign = Math.sign(b[k]! - a[k]!);
      if (direction !== 0 && sign !== direction) return false;
      direction = sign;
      lastMoved = true;
    }
  }
  return lastMoved;
}

/** Consecutive failing verifications with an identical signature that count as repeated (the first failure plus two repairs that did not change it). */
export const REPEATED_FAILURE_LIMIT = 3;

/**
 * One repair turn is not evidence of a loop: the pipeline escalates the coder's reasoning after two failing verifications in a row, and that escalation gets a repair turn before any stall is declared.
 * So every kind needs at least two repair turns (three verifications).
 */
export const MIN_REPAIR_ATTEMPTS = 3;

const failureLabel = (outcome: RepairAttempt["outcome"]) => outcome === "tests" ? "verification" : outcome === "scope" ? "file-scope" : "differential";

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
    return { kind: "repeated_test_failure", phase: "repair", message: `the same ${failureLabel(latest.outcome)} failure repeated ${REPEATED_FAILURE_LIMIT} times despite ${REPEATED_FAILURE_LIMIT - 1} different repair attempts`, evidence: [`failure signature ${short(latest.signature!)} at attempts ${n - REPEATED_FAILURE_LIMIT + 1}-${n}`, `diffs ${tail.map((a) => short(a.diffSha256)).join(", ")}`] };
  }
  // FNXC:AutonomousRunStagnation 2026-12-21-19:12: the same check failing with changed measured values is progress only while the values improve; oscillating or worsening values are a loop.
  if (tail.every(a => a.invalidMeasurement && a.outcome === latest.outcome)) {
    return { kind: "no_progress", phase: "repair", message: "three consecutive invalid measurements", evidence: tail.map(a => short(a.diffSha256)) };
  }
  const measured = tail.map((a) => a.measurement);
  if (tail.length === REPEATED_FAILURE_LIMIT && tail.every((a) => a.outcome === latest.outcome) && measured.every((m) => m && m.shape === latest.measurement!.shape) && !measuredProgress(measured as FailureMeasurement[])) {
    const trend = measured.map((m) => m!.distance ?? m!.values.join("/")).join(" -> ");
    return { kind: "no_progress", phase: "repair", message: `the measured values of the failing ${failureLabel(latest.outcome)} did not improve over ${REPEATED_FAILURE_LIMIT - 1} repair attempts (${trend})`, evidence: [`failure shape ${short(latest.measurement!.shape)} at attempts ${n - REPEATED_FAILURE_LIMIT + 1}-${n}`, `${measured.every((m) => m!.distance !== undefined) ? "expected/actual distance" : "measured values"}: ${trend}`, `diffs ${tail.map((a) => short(a.diffSha256)).join(", ")}`] };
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
