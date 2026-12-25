/**
 * FNXC:AutonomousRunReviewFindings 2026-12-21-09:11:
 * Evidence-backed reviewer findings (operator request, phase after PR14/PR15).
 * The reviewer reports each blocking problem as a structured finding: a unique id, severity, affected acceptance criteria, file and line, expected versus actual behavior, independently checkable evidence and explicit acceptance criteria for the fix.
 * A "reproducible" finding carries a shell command that exits non-zero while the defect exists; the controller runs it itself before the finding may count as grounds for rejection.
 * A "judgment" finding (architecture, security, maintainability) needs no executable reproduction but must cite evidence; `escalate: true` hands the question to the operator instead of the coder.
 * Reviewer-supplied commands are untrusted input: each runs in a fresh disposable copy of the candidate workspace under the same process limits as the verification command (timeout, output cap, the run's Python environment), never in the workspace itself.
 *
 * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
 * Codex acceptance F6: the copy alone was not isolation (a symlink in the copy, or an absolute path, wrote outside it). Each reproduction now runs in an OS sandbox (sandbox.ts): only the copy and a per-command scratch HOME are writable, the real HOME, /run and the controller's run directory are hidden, there is no network, and the environment is allowlisted.
 * With no working sandbox (macOS, no user namespaces) a reproduction is not run and stays "unverified" (fail closed).
 * Fail-closed rules: a reproduction that times out or cannot run is "unverified" and still counts; a malformed blocking finding still counts (labelled unvalidated); only a reproduction that exits 0 on the candidate refutes a finding. The controller never turns a rejection into an approval.
 */
import type { SandboxRuntime } from "./runtimes.js";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { untrustedChildEnv } from "./child-network.js";
import { probeErrorProblem, probeScopeProblem } from "./probes.js";
import { tailText, type CommandResult, type RunCommandOptions } from "./process.js";
import { commandSandbox, runSandboxed, sandboxEnv, type SandboxCapability } from "./sandbox.js";

export type FindingSeverity = "critical" | "major" | "minor";
export type FindingKind = "reproducible" | "judgment";
/**
 * confirmed: the reproduction failed on the candidate (defect observed by the controller).
 * not_reproduced: it exited 0 (the claimed defect did not show; the finding is refuted).
 * unverified: it timed out, could not start, or exceeded the per-round cap; counts as grounds (fail closed).
 * not_required: a judgment or advisory finding, or a malformed one without a command.
 */
export type FindingValidationStatus = "confirmed" | "not_reproduced" | "unverified" | "not_required";

export interface FindingValidation {
  status: FindingValidationStatus;
  command?: string;
  exitCode?: number | null;
  /** The probe could not show anything about the candidate (probes.ts): counted as unverified, never as confirmation or refutation. */
  meaningless?: boolean;
  timedOut?: boolean;
  outputTail?: string;
  durationMs?: number;
  /** Why a reproduction was not run or not conclusive. */
  note?: string;
  /** The command could not run at all (exit 126/127): the reviewer is asked to correct it. */
  unrunnable?: boolean;
  /** How the reproduction was isolated: an OS sandbox backend, or "unsandboxed" when the operator allowed running without one. */
  sandbox?: "bwrap" | "unshare" | "unsandboxed";
}

export interface ReviewFinding {
  /** Controller-assigned, unique within the run: R<round>-F<n>. */
  id: string;
  /** The reviewer's own label, kept for cross-reference. */
  reviewerId?: string;
  severity: FindingSeverity;
  kind: FindingKind;
  /** Acceptance criterion ids (1-based) the finding affects. */
  criteria: number[];
  file?: string;
  line?: number;
  summary: string;
  expected?: string;
  actual?: string;
  /** Shell command run from the repository root; must exit non-zero while the defect exists. */
  reproduction?: string;
  evidence?: string;
  /** What the remediation must achieve for the finding to be resolved. */
  acceptance?: string;
  /** Verbatim task or requirement text the expected behavior rests on, as the reviewer reads it (L3). */
  basis?: string;
  /** Controller's record of the normative basis, apart from reproducibility: "quoted" when `basis` is verbatim specification text, else "unestablished" (L3). */
  normative?: "quoted" | "unestablished";
  /** A judgment the operator must make (not something the coder can settle). */
  escalate: boolean;
  /** Missing or invalid required fields. */
  problems: string[];
  validation?: FindingValidation;
}

export const isBlocking = (finding: Pick<ReviewFinding, "severity">): boolean => finding.severity !== "minor";

const SEVERITIES: readonly FindingSeverity[] = ["critical", "major", "minor"];
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/**
 * Parse the reviewer's `findings` array. Returns undefined when the field is absent (a legacy verdict with free-text issues only), so older reviewers and fixtures keep their behavior.
 * Unknown severities fail closed to "major"; criterion ids outside the plan are dropped and reported as a problem.
 */
export function parseFindings(value: unknown, criteriaCount: number, round: number | string): ReviewFinding[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return [{
    id: `R${round}-F1`, severity: "major", kind: "judgment", criteria: [], summary: "Malformed reviewer finding payload",
    escalate: false, problems: ["findings must be an array"],
  }];
  const findings: ReviewFinding[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      const finding: ReviewFinding = {
        id: `R${round}-F${findings.length + 1}`, severity: "major", kind: "judgment", criteria: [],
        summary: "Malformed reviewer finding entry", escalate: false, problems: ["finding entry must be an object"],
      };
      finding.problems.push(...missingFields(finding));
      findings.push(finding);
      continue;
    }
    const record = entry as Record<string, unknown>;
    const problems: string[] = [];
    const severityText = text(record.severity)?.toLowerCase();
    const severity = SEVERITIES.includes(severityText as FindingSeverity) ? (severityText as FindingSeverity) : "major";
    if (!severityText) problems.push("severity missing (treated as major)");
    else if (severity !== severityText) problems.push(`unknown severity "${severityText}" (treated as major)`);
    const reproduction = text(record.reproduction) ?? text(record.command);
    const kindText = text(record.kind)?.toLowerCase();
    const kind: FindingKind = kindText === "judgment" ? "judgment" : kindText === "reproducible" ? "reproducible" : reproduction ? "reproducible" : "judgment";
    const rawCriteria = Array.isArray(record.criteria) ? record.criteria : record.criteria === undefined ? [] : [record.criteria];
    const ids = rawCriteria.map((c) => (typeof c === "number" ? c : Number(c)));
    const criteria = [...new Set(ids.filter((id) => Number.isInteger(id) && id >= 1 && id <= criteriaCount))];
    if (ids.length > criteria.length) problems.push(`criteria outside 1-${criteriaCount} ignored`);
    const lineValue = typeof record.line === "number" ? record.line : Number(record.line);
    const finding: ReviewFinding = {
      id: `R${round}-F${findings.length + 1}`,
      ...(text(record.id) ? { reviewerId: text(record.id) } : {}),
      severity,
      kind,
      criteria,
      ...(text(record.file) ? { file: text(record.file) } : {}),
      ...(Number.isInteger(lineValue) && lineValue > 0 ? { line: lineValue } : {}),
      summary: text(record.summary) ?? text(record.title) ?? "",
      ...(text(record.expected) ? { expected: text(record.expected) } : {}),
      ...(text(record.actual) ? { actual: text(record.actual) } : {}),
      ...(kind === "reproducible" && reproduction ? { reproduction } : {}),
      ...(text(record.evidence) ? { evidence: text(record.evidence) } : {}),
      ...(text(record.acceptance) ? { acceptance: text(record.acceptance) } : {}),
      ...(text(record.basis) ? { basis: text(record.basis) } : {}),
      escalate: record.escalate === true,
      problems,
    };
    finding.problems.push(...missingFields(finding));
    findings.push(finding);
  }
  return findings;
}

/** Required fields: every finding needs a summary, file and acceptance criteria; a reproducible one a command plus expected and actual behavior; a judgment one evidence. */
function missingFields(finding: ReviewFinding): string[] {
  const required: Array<[keyof ReviewFinding, string]> = [["summary", "summary"], ["file", "file"], ["acceptance", "acceptance criteria"]];
  if (finding.kind === "reproducible") required.push(["reproduction", "reproduction command"], ["expected", "expected behavior"], ["actual", "actual behavior"]);
  else required.push(["evidence", "evidence"]);
  return required.filter(([key]) => !finding[key]).map(([, label]) => `${label} missing`);
}

export interface ValidateFindingsOptions {
  /** The candidate workspace; each command runs in a fresh copy of it. */
  workspaceDir: string;
  /** Per command; a function is evaluated before each command so a run deadline is respected across the whole pass. */
  timeoutMs?: number | (() => number);
  /** false: record reproducible findings as unverified without running anything (a read-only --static-review reviewer has no shell, so its commands are not executed for it). */
  execute?: boolean;
  maxOutputChars?: number;
  /** Reproductions executed per call; further reproducible findings stay unverified (fail closed). */
  maxRuns?: number;
  env?: NodeJS.ProcessEnv;
  /** OS sandbox for reproductions (default: the process-wide detection, sandbox.ts). */
  sandbox?: SandboxCapability;
  /** @deprecated Ignored. Untrusted reproductions are never permitted to run without an OS sandbox. */
  allowUnsandboxed?: boolean;
  /** Directories the sandboxed command must not see (the controller's run directory); the real HOME and /run are always hidden. */
  hide?: readonly string[];
  /** Directories re-exposed read-only inside the sandbox (the run's Python environment, which lives in the hidden run directory). */
  readOnly?: readonly string[];
  /** P-07: approved Node runtime for independently reproduced findings. */
  runtime?: SandboxRuntime;
  /** Test seam: replaces execution entirely (no sandbox is detected or used). */
  run?: (command: string, options: RunCommandOptions) => Promise<CommandResult>;
}

export const NO_SANDBOX_NOTE = "not run: no OS sandbox available";

export const DEFAULT_REPRODUCTION_TIMEOUT_MS = 60_000;
export const MAX_REPRODUCTIONS_PER_ROUND = 8;

/**
 * FNXC:AutonomousRunReviewFindings 2026-12-21-09:38:
 * Reviewer commands never receive credential-like environment variables (provider keys, tokens, passwords): their values are blanked for the command.
 * This narrows what an untrusted command can read; it is not a sandbox.
 */
export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return untrustedChildEnv({ base: env });
}

/**
 * FNXC:AutonomousRunReviewFindings 2026-12-24-11:37:
 * N4 (DealSpec#23 8030217447, live run 51557681503): probe-mode reviewers work in a controller review copy (a fusion-review-<random>/work directory under the temp root, pipeline.ts) and wrote reproductions as `cd <that copy> && ...`.
 * The copy no longer exists when the controller validates (or re-checks) the finding on a fresh copy, so the shell's cd failure (exit 2) was recorded as a confirmed defect for every such finding.
 * References to any controller review copy are pointed at the validation copy before the command runs, so the candidate's behavior decides; the recorded command keeps the reviewer's text.
 */
export function localizeReviewCopy(command: string, copy: string): string {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const roots = [...new Set([tmpdir(), "/tmp", "/private/tmp"])].map(escape).join("|");
  return command.replace(new RegExp(`(?:${roots})/fusion-review-[A-Za-z0-9]+/work(?=$|[/\\s'"\`;&|)])`, "g"), () => copy);
}

/** Run every blocking reproducible finding's command against a fresh copy of the candidate and record the observed result. */
export async function validateFindings(findings: readonly ReviewFinding[], options: ValidateFindingsOptions): Promise<ReviewFinding[]> {
  const maxRuns = options.maxRuns ?? MAX_REPRODUCTIONS_PER_ROUND;
  let runs = 0;
  const validated: ReviewFinding[] = [];
  for (const finding of findings) {
    if (!isBlocking(finding) || finding.kind !== "reproducible" || !finding.reproduction) {
      validated.push({ ...finding, validation: { status: "not_required", ...(finding.kind === "reproducible" && isBlocking(finding) ? { note: "no reproduction command" } : {}) } });
      continue;
    }
    if (options.execute === false) {
      validated.push({ ...finding, validation: { status: "unverified", command: finding.reproduction, note: "not executed: static review" } });
      continue;
    }
    if (runs >= maxRuns) {
      validated.push({ ...finding, validation: { status: "unverified", command: finding.reproduction, note: `not run: more than ${maxRuns} reproductions this round` } });
      continue;
    }
    // A probe that cannot exercise the repository is neither a confirmation nor a refutation (probes.ts); it is not run.
    const scope = probeScopeProblem(localizeReviewCopy(finding.reproduction, "."), options.workspaceDir, [finding.file ?? ""]);
    if (scope) {
      validated.push({ ...finding, validation: { status: "unverified", command: finding.reproduction, note: `not evidence: ${scope}`, meaningless: true } });
      continue;
    }
    // Untrusted reproductions never run without OS isolation, even if a legacy caller passes the old opt-in.
    const sandbox = options.run ? undefined : options.sandbox ?? await commandSandbox();
    if (sandbox?.kind === "none") {
      validated.push({ ...finding, validation: { status: "unverified", command: finding.reproduction, note: `${NO_SANDBOX_NOTE} (${sandbox.reason ?? "unknown reason"}); unsandboxed execution is disabled` } });
      continue;
    }
    runs++;
    const root = await mkdtemp(join(tmpdir(), "fusion-finding-"));
    try {
      const copy = join(root, "work");
      await cp(options.workspaceDir, copy, { recursive: true, verbatimSymlinks: true });
      const timeoutMs = typeof options.timeoutMs === "function" ? options.timeoutMs() : options.timeoutMs ?? DEFAULT_REPRODUCTION_TIMEOUT_MS;
      const limits = { timeoutMs, maxOutputChars: options.maxOutputChars ?? 4000 };
      let result: CommandResult;
      if (options.run) {
        result = await options.run(localizeReviewCopy(finding.reproduction, copy), { ...limits, cwd: copy, env: { ...scrubbedEnv(), PYTHONPYCACHEPREFIX: join(root, "pycache"), ...options.env } });
      } else if (sandbox) {
        const home = join(root, "home");
        await mkdir(home);
        result = await runSandboxed(sandbox, localizeReviewCopy(finding.reproduction, copy), {
          cwd: copy, writable: [copy, home], hide: options.hide, readOnly: options.readOnly, venv: options.env?.VIRTUAL_ENV,
          ...(options.runtime ? { runtime: options.runtime } : {}),
        }, { ...limits, env: sandboxEnv({}, home) });
      } else {
        throw new Error(NO_SANDBOX_NOTE);
      }
      const isolation = options.run ? {} : { sandbox: sandbox!.kind };
      // Exit 126/127: the shell could not find or execute the command, which shows nothing about the candidate.
      const unrunnable = result.exitCode === 126 || result.exitCode === 127;
      // A failure the probe itself explains (its own typo, a missing script or module) shows nothing about the candidate.
      const selfInflicted = !unrunnable && !result.timedOut && result.exitCode !== null && result.exitCode !== 0 ? probeErrorProblem(result.output, options.workspaceDir) : undefined;
      const status: FindingValidationStatus = result.timedOut || result.exitCode === null || unrunnable || selfInflicted ? "unverified" : result.exitCode === 0 ? "not_reproduced" : "confirmed";
      const note = unrunnable ? `could not run (exit ${result.exitCode}: command not found or not executable)` : selfInflicted ? `not evidence: ${selfInflicted}` : result.timedOut ? "timed out" : "did not exit normally";
      validated.push({
        ...finding,
        validation: { status, command: finding.reproduction, exitCode: result.exitCode, timedOut: result.timedOut, outputTail: tailText(result.output, 2000), durationMs: result.durationMs, ...(status === "unverified" ? { note } : {}), ...(unrunnable ? { unrunnable: true } : {}), ...(selfInflicted ? { meaningless: true } : {}), ...isolation },
      });
    } catch (error) {
      validated.push({ ...finding, validation: { status: "unverified", command: finding.reproduction, note: `could not run: ${error instanceof Error ? error.message : String(error)}` } });
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }
  return validated;
}

export interface FindingsAssessment {
  /** Blocking findings that justify a revision: confirmed or unverified reproductions, judgment findings for the coder, and malformed blocking findings (labelled unvalidated). */
  grounds: ReviewFinding[];
  /** Blocking judgment findings the operator must decide. */
  escalations: ReviewFinding[];
  /** Blocking reproducible findings whose reproduction exited 0 on the candidate. */
  refuted: ReviewFinding[];
  advisory: ReviewFinding[];
  /** Unmet criteria no finding addresses. */
  uncoveredCriteria: number[];
  /** Unmet criteria whose only findings were refuted. */
  unsubstantiatedCriteria: number[];
  /** Field problems of blocking findings, by id. */
  problems: string[];
}

export function assessFindings(findings: readonly ReviewFinding[], unmetCriteria: readonly number[]): FindingsAssessment {
  const blocking = findings.filter(isBlocking);
  const refuted = blocking.filter((f) => f.validation?.status === "not_reproduced");
  const escalations = blocking.filter((f) => f.escalate && f.validation?.status !== "not_reproduced");
  const grounds = blocking.filter((f) => !refuted.includes(f) && !escalations.includes(f));
  const standing = [...grounds, ...escalations];
  const uncoveredCriteria = unmetCriteria.filter((id) => !blocking.some((f) => f.criteria.includes(id)));
  const unsubstantiatedCriteria = unmetCriteria.filter((id) => !uncoveredCriteria.includes(id) && !standing.some((f) => f.criteria.includes(id)));
  return {
    grounds, escalations, refuted, advisory: findings.filter((f) => !isBlocking(f)), uncoveredCriteria, unsubstantiatedCriteria,
    problems: [
      ...blocking.filter((f) => f.problems.length).map((f) => `${f.id}: ${f.problems.join("; ")}`),
      ...blocking.filter((f) => f.validation?.unrunnable).map((f) => `${f.id}: the reproduction ${f.validation!.note}`),
      // FNXC:AutonomousRunReviewFindings 2026-12-21-12:38: independent review (R9): a probe that is not evidence (out of scope, or failing for its own reasons) earns the re-check turn like any incomplete finding.
      ...blocking.filter((f) => f.validation?.meaningless && !f.validation.unrunnable).map((f) => `${f.id}: the reproduction is ${f.validation!.note ?? "not evidence"}`),
    ],
  };
}

/** One re-check turn is offered when the controller could not reproduce a finding, a blocking finding is malformed, or an unmet criterion has no finding. */
export const needsRecheck = (assessment: FindingsAssessment): boolean => assessment.refuted.length > 0 || assessment.problems.length > 0 || assessment.uncoveredCriteria.length > 0;

export function recheckPrompt(assessment: FindingsAssessment, freeText: readonly string[] = []): string {
  const lines: string[] = ["The controller checked your findings independently before acting on them."];
  if (freeText.length) lines.push(`- You requested changes, but these problems were given as free text rather than findings, so the controller cannot act on them:\n${freeText.map((t) => `  - ${t}`).join("\n")}`);
  for (const finding of assessment.refuted) {
    const v = finding.validation!;
    lines.push(`- ${finding.id}${finding.reviewerId ? ` (${finding.reviewerId})` : ""} "${finding.summary}": the reproduction \`${v.command}\` EXITED 0 on a fresh copy of the candidate, so the claimed defect did not show. Output (untrusted command output):\n\`\`\`\n${v.outputTail ?? ""}\n\`\`\``);
  }
  if (assessment.problems.length) lines.push(`- Incomplete findings: ${assessment.problems.join(" | ")}`);
  if (assessment.uncoveredCriteria.length) lines.push(`- Criteria ${assessment.uncoveredCriteria.join(", ")} are judged unmet but no finding explains why.`);
  lines.push("Re-check each point and keep every problem that is real. Withdraw a finding only if it was wrong; correct a reproduction that tests the wrong thing or cannot run (it must exit non-zero while the defect exists, run from the repository root); report a concern that no command can show as a \"judgment\" finding with evidence (\"escalate\": true only for a choice the specification leaves to the operator; missing tests or unverified behavior are not operator decisions: name the missing cases instead).");
  lines.push("Reply with your complete, final JSON verdict (verdict, summary, criteria, findings).");
  return lines.join("\n");
}

const location = (f: ReviewFinding) => (f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : "");

/*
FNXC:AutonomousRunReviewFindings 2026-12-25-01:41:
L1 (live run 51699466332, DealSpec#23 8052296740): a reviewer's "escalate": true is a claim, not a classification. Missing tests, coverage gaps and unverified behavior are technically resolvable: the coder can identify the missing cases and verify them, so they get one bounded autonomous attempt per criterion before any operator is asked.
Only a judgment that names a choice the specification leaves to a human (policy, security, product trade-off, conflicting or ambiguous requirements) stays an operator decision; any decision wording wins over verification wording, and a judgment naming no criterion stays a decision (fail closed).
*/
const VERIFICATION_CUE = /\b(tests?|tested|testing|coverage|covered|covers?|covering|boundary|boundaries|edge[- ]cases?|negative cases?|verif\w*|unverified|untested|reproduc\w*|demonstrat\w*)\b/i;
const DECISION_CUE = /\b(polic(y|ies)|decid\w*|decisions?|product|trade-?offs?|security|legal|licen[cs]\w*|privacy|personal data|complian\w*|conflict\w*|ambigu\w*|choose|choice|approv\w*)\b/i;

/** An escalated judgment the coder can settle by adding verification, as opposed to a choice only the operator can make. */
export function isResolvableJudgment(finding: Pick<ReviewFinding, "kind" | "criteria" | "summary" | "evidence" | "acceptance">): boolean {
  if (finding.kind !== "judgment" || !finding.criteria.length) return false;
  const text = [finding.summary, finding.evidence ?? "", finding.acceptance ?? ""].join("\n");
  return VERIFICATION_CUE.test(text) && !DECISION_CUE.test(text);
}

/** An operator judgment held while independently confirmed defects are corrected; it blocks approval until the operator decides it. */
export interface PendingJudgment { id: string; round: number; criteria: number[]; summary: string }

export const JUDGMENT_RESOLUTION_NOTE = "Technically resolvable without an operator decision: identify the specific missing cases (boundaries, negative or malformed inputs, every required output mode), add targeted tests that assert each observable result, or otherwise verify the behavior independently. If the specification does not require what this finding asks, dispute it instead of changing code.";

/** The revision issue for a resolvable judgment: the finding plus the bounded-resolution instruction. */
export const formatResolutionIssue = (finding: ReviewFinding): string => `${formatFindingIssue(finding)}\n${JUDGMENT_RESOLUTION_NOTE}`;

/** One revision issue per ground, with the controller's own observation for reproductions. */
export function formatFindingIssue(finding: ReviewFinding): string {
  const v = finding.validation;
  const parts = [`[${finding.id} ${finding.severity}${finding.criteria.length ? `, criteria ${finding.criteria.join(", ")}` : ""}]${location(finding)} ${finding.summary}`];
  if (finding.expected || finding.actual) parts.push(`Expected: ${finding.expected ?? "?"}. Actual: ${finding.actual ?? "?"}.`);
  if (v?.status === "confirmed") parts.push(`Reproduction (confirmed by the controller, exit ${v.exitCode}): \`${v.command}\`\nOutput (untrusted command output):\n${tailText(v.outputTail ?? "", 800)}`);
  else if (v?.status === "unverified") parts.push(`Reproduction (not independently confirmed: ${v.note ?? "inconclusive"}): \`${v.command}\``);
  else if (finding.kind === "judgment") parts.push(`Reviewer judgment (not executable): ${finding.evidence ?? "no evidence given"}`);
  /*
  FNXC:AutonomousRunReviewFindings 2026-12-25-02:02:
  L3: a confirmed reproduction shows observed behavior; whether that behavior violates the specification is the reviewer's reading. The coder sees which findings quote the requirement they rest on and which do not, and that a reading the task does not settle is disputed (one binding adjudication), not coded.
  */
  if (finding.normative === "quoted") parts.push(`Requirement it rests on (verbatim): "${finding.basis}". This is the reviewer's reading; if the task text admits a reading under which the current behavior is correct, dispute the finding instead of changing correct code.`);
  else if (finding.normative === "unestablished") parts.push("Normative basis not established: the controller reproduced the observed behavior, but the finding quotes no requirement text that demands the expected behavior. Reproducibility is not normative correctness: correct it if the task requires it; if the task does not require it or is ambiguous on it, dispute it (an independent adjudicator decides once; a question the task does not settle goes to the operator).");
  if (finding.problems.length) parts.push(`Incomplete finding: ${finding.problems.join("; ")}.`);
  if (finding.acceptance) parts.push(`Done when: ${finding.acceptance}`);
  return parts.join("\n");
}

/** Reviewer instructions for structured findings (appended to the reviewer system prompt). */
export const FINDINGS_GUIDE = `Report every problem as an entry of "findings" (an empty list when there is none): {"id": "<your label>", "severity": "critical" | "major" | "minor", "kind": "reproducible" | "judgment", "criteria": [<affected criterion ids>], "file": "<path>", "line": <number>, "summary": "<the defect>", "expected": "<correct behavior>", "actual": "<observed behavior>", "reproduction": "<shell command run from the repository root that EXITS NON-ZERO while the defect exists and 0 once fixed, e.g. python3 -c \\"import m; assert m.f(-1) == 0, m.f(-1)\\">", "evidence": "<what you observed or the reasoning>", "acceptance": "<what a fix must achieve>", "basis": "<verbatim task or requirement text the expected behavior rests on>", "escalate": false}.
A failing reproduction shows observed behavior, not that the specification forbids it: quote in "basis" the exact requirement text your expectation rests on, and say in "evidence" when the text admits another reading.
"minor" findings are advisory and never block approval. Every criterion you mark unmet needs at least one blocking finding that names it.
Use "reproducible" whenever behavior can be shown by a command: the controller runs that command itself on a fresh copy of the candidate, and a finding whose command exits 0 is not acted on. Use "judgment" only for concerns no command can show (architecture, security, maintainability), with concrete evidence; set "escalate": true only for a choice the specification leaves to the operator (policy, security, a product trade-off, conflicting or ambiguous requirements). Missing or insufficient tests, coverage gaps and unverified behavior are never operator decisions: report them with "escalate": false and name the specific missing cases.`;
