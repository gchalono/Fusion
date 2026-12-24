/**
 * FNXC:AutonomousRunProbes 2026-12-21-11:13:
 * Audit finding "meaningless verification probes" (independently reproduced): a reviewer reproduction such as `false` or `exit 1` "confirmed" a finding, one that crashed on its own typo or on a module outside the repository confirmed it too, and `true` refuted it; a planner-chosen verify command such as `true`, or a test run that collected no tests, counted as passing verification.
 * A probe only counts as evidence when it exercises the repository: it must name a file or top-level module of the workspace, must not be a bare exit-status command, and a failure must not be explained by the probe itself (command not found, a syntax error in inline code, a missing script, an import of a module the repository does not contain).
 * Probes that fail these checks are "unverified": never a confirmation, never a refutation. Verification that ran no tests is not a pass.
 * These are heuristics on command text and output; they reject the observed classes of meaningless probes, they do not prove a probe is relevant.
 */
import { existsSync, readdirSync } from "node:fs";
import { basename, extname, join } from "node:path";

/** A command that only sets an exit status or prints text, whatever the repository contains. `test`/`[` are not listed: `test -f CHANGELOG.md` checks the repository; `test 1 -eq 2` is still rejected by the scope check because it names no repository file. */
const TRIVIAL_STEP = /^(?:true|false|:|exit(?:\s+-?\d+)?|echo(?:\s[^;&|]*)?|printf(?:\s[^;&|]*)?|sleep\s+\d+)$/;

export function isTrivialCommand(command: string): boolean {
  const steps = command.trim().split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean);
  return steps.length > 0 && steps.every((step) => TRIVIAL_STEP.test(step.replace(/^\(+|\)+$/g, "").trim()));
}

/*
FNXC:AutonomousRunReviewEvidence 2026-12-23-17:53:
Claude-3 independent qualification of #127 (run 51314230674): a cited probe that exited non-zero, or a cited `ls -la`, substantiated a criterion as met and the change was delivered.
A probe demonstrates a met criterion only when it completed successfully (exit 0, not timed out), is not a bare exit-status command, and is not only a read-only listing or file dump: reading files is inspection, not exercising behavior.
A negative probe still counts when it exits 0 after checking the rejection itself (for example comparing the HTTP status), so a probe expressing "this must fail" stays possible.
*/
const READ_ONLY_STEP = /^(?:ls|ll|pwd|tree|find|stat|du|file|cat|head|tail|wc|less|more|realpath|readlink|basename|dirname)(?:\s|$)/;

/** True when every step of the command only lists or dumps files. */
export function isReadOnlyListing(command: string): boolean {
  const steps = command.trim().split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean);
  return steps.length > 0 && steps.every((step) => {
    const s = step.replace(/^\(+|\)+$/g, "").trim().replace(/^cd\s+\S+$/, "pwd");
    return READ_ONLY_STEP.test(s) || TRIVIAL_STEP.test(s);
  });
}

/** A reviewer probe that can substantiate a met criterion: completed successfully and exercised more than an exit status or a file listing. */
export function isEvidenceProbe(probe: { command: string; exitCode: number | null; timedOut: boolean }): boolean {
  return probe.exitCode === 0 && !probe.timedOut && !isTrivialCommand(probe.command) && !isReadOnlyListing(probe.command);
}

/** Attribute an explicitly located reviewer probe to the mounted base or the candidate copy. */
export function reviewerProbeTarget(command: string, candidateRoot: string, referenceRoots: readonly string[]): "candidate" | "base_reference" | "unknown" {
  const normalized = command.replace(/\\+/g, "/");
  if (referenceRoots.some((root) => root && normalized.includes(root.replace(/\\+/g, "/")))) return "base_reference";
  // Relative references used by the review layout: `cd ../base`, `git -C base`, or `python ../base/...`.
  if (/(?:^|[;&|\s])(?:cd\s+|(?:git\s+)?-C\s+)?(?:\.\.\/)?base(?:\/|\s|$)/m.test(normalized)) return "base_reference";
  if (candidateRoot && !normalized.includes("/base/")) return "candidate";
  return "unknown";
}

type EvidenceCategory = "documentation" | "tests" | "maintainability" | "behavior";
const CATEGORY_TERMS: ReadonlyArray<[Exclude<EvidenceCategory, "behavior">, RegExp]> = [
  ["documentation", /\b(?:readme|documentation|documented|usage|examples?)\b/i],
  ["tests", /\b(?:tests?|coverage|repeatable)\b/i],
  ["maintainability", /\b(?:maintainability|layering|readable|style|formatting)\b/i],
];
const CATEGORY_PROBES: Record<Exclude<EvidenceCategory, "behavior">, RegExp> = {
  documentation: /(?:^|[\s/])(?:README(?:\.\w+)?|docs\/)/i,
  tests: /(?:^|[\s/])tests?\/|\b(?:unittest|pytest|vitest|jest|mocha|cargo test|go test)\b/i,
  maintainability: /\.(?:py|ts|tsx|js|jsx|go|rs)\b|\b(?:ruff|eslint|mypy|pyright)\b/i,
};

/*
FNXC:AutonomousRunReviewEvidence 2026-12-24-01:40:
Operator directive after live run 51481197233 (DealSpec#23 comments 8016220330, 8016311120): relevant source inspection is maintainability and documentation evidence; it never substitutes for behavioral verification.
A successful read of files the criterion is about (`cat csvstats/stats.py`, `head README.md`) is how a reviewer judges layering, formatting or documented usage, and the strict rule turned such a judgement into an assessment gap that blocked repair of an unrelated validated defect.
Inspection counts only for a criterion whose every named category is documentation or maintainability; behavior and tests criteria still need an executed, non-listing probe.
*/
const CONTENT_READ_STEP = /^(?:cat|head|tail|less|more|nl|sed\s+-n)\s+\S/;
const INSPECTION_CATEGORIES: ReadonlySet<EvidenceCategory> = new Set(["documentation", "maintainability"]);

/** A read-only command that reads at least one file's content: every step lists, reads or changes directory, nothing is redirected or edited in place. */
export function isSourceInspection(command: string): boolean {
  if (/>|\s-i\b/.test(command)) return false;
  const steps = command.trim().split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean).map((step) => step.replace(/^\(+|\)+$/g, "").trim());
  return steps.length > 0 && steps.some((s) => CONTENT_READ_STEP.test(s))
    && steps.every((s) => CONTENT_READ_STEP.test(s) || READ_ONLY_STEP.test(s) || TRIVIAL_STEP.test(s) || /^cd\s+\S+$/.test(s));
}

/** Every evidence category a criterion names; a criterion naming none is a behavior criterion. */
export function criterionEvidenceCategories(criterion: string): EvidenceCategory[] {
  const named = CATEGORY_TERMS.filter(([, terms]) => terms.test(criterion)).map(([category]) => category);
  return named.length ? named : ["behavior"];
}

type CitableProbe = { id: string; command: string; exitCode: number | null; timedOut: boolean; workspace?: { kind: "candidate" | "base_reference" | "unknown"; tree: string } };

/** Whether a command declares `label` as one of the reviewer's own sub-probe labels (`# P9`, `echo "P9 ...`, `print("P9`, or `P9:` at a line start). */
function declaresProbeLabel(command: string, label: string): boolean {
  const mark = String.raw`[=\-\[]*\s*`;
  const forms = [
    new RegExp(String.raw`^#+\s*${mark}${label}\b`),
    new RegExp(String.raw`^(?:ba|z)?sh\s+(?:-[a-zA-Z]+\s+)*["']\s*#+\s*${mark}${label}\b`),
    new RegExp(String.raw`^(?:echo|printf)\s+(?:-[a-zA-Z]+\s+)*["']?${mark}${label}\b`),
    new RegExp(String.raw`\bprint\(\s*f?["']${mark}${label}\b`),
    new RegExp(String.raw`^${label}\s*[:)]`),
  ];
  return command.split(/\n|;|&&|\|\|/).map((step) => step.trim()).some((step) => forms.some((form) => form.test(step)));
}

/**
 * The controller probes a citation in reviewer evidence resolves to.
 *
 * FNXC:AutonomousRunEvidence 2026-12-24-10:20:
 * Live run 51557681503, observation N3 (DealSpec#23 comment 8028960879): the reviewer labelled sub-probes inside one script (`# P8` ... `# P12` inside controller probe P4) and cited those labels, so `P9` matched no controller probe and met criteria became gaps, while a label such as `P1` could resolve to a different command's success.
 * A cited `Pn` resolves to the controller probe `Pn` plus every other executed command of the session that declares `Pn` as its own label; one candidate is unambiguous, several are ambiguous.
 * Evidence rules treat an ambiguous citation strictly for a met judgement (every candidate must qualify), so a sub-probe label never borrows another command's success.
 */
export function resolveProbeCitations<T extends Pick<CitableProbe, "id" | "command">>(evidence: string, probes: readonly T[]): Array<{ cited: string; probes: T[] }> {
  return [...new Set(evidence.match(/\bP\d+\b/g) ?? [])].map((cited) => {
    const exact = probes.filter((probe) => probe.id === cited);
    const labelled = probes.filter((probe) => probe.id !== cited && declaresProbeLabel(probe.command, cited));
    return { cited, probes: [...exact, ...labelled] };
  });
}

/**
 * Why a cited probe cannot support the reviewer’s assessment of this criterion, if any.
 *
 * FNXC:AutonomousRunReviewEvidence 2026-12-24-00:09:
 * Acceptance-lane finding S1 on d44c7b56 (DealSpec#23 comment 8014014006): approval-side evidence must stay as strict as rejection-side evidence, because requireExecutedEvidence only checks that some recorded probe id is cited.
 * Evidence-gap wording ("could not verify") is a gap whether the criterion is judged met or unmet.
 * A met judgement needs at least one cited probe of the reviewed candidate tree that completed successfully and is a real evidence probe (isEvidenceProbe: not a bare exit status, not only a listing or file dump).
 * Relevance accepts any category the criterion names, so a compound criterion ("expose subtract, add regression tests and document README usage") is supported by a unit-test run; hosted run 51444374564 re-opened such matrices when only the first-matching category counted.
 * A criterion that names only documentation is not supported by a behavior or test probe.
 * Judgements that cite no probe id are not second-guessed here; whether a traced approval cites executed evidence at all stays with requireExecutedEvidence.
 *
 * FNXC:AutonomousRunReviewEvidence 2026-12-24-01:40:
 * Exception to "not a file dump": a met judgement of a criterion that names only documentation and/or maintainability may rest on a successful candidate inspection of the relevant files (isSourceInspection plus the category's file pattern).
 */
export function criterionProbeEvidenceProblem(
  criterion: string,
  evidence: string,
  probes: readonly { id: string; command: string; exitCode: number | null; timedOut: boolean; workspace?: { kind: "candidate" | "base_reference" | "unknown"; tree: string } }[],
  expectedTree: string,
  assessmentMet = true,
): string | undefined {
  if (/\b(?:not fully evidenced|not fully demonstrated|insufficient evidence|not adequately demonstrated|could not verify|not verified)\b/i.test(evidence)) {
    return "the reviewer described an evidence gap, not an observed implementation defect";
  }
  const citations = resolveProbeCitations(evidence, probes);
  if (!citations.length) return undefined;
  const resolved = citations.filter((citation) => citation.probes.length);
  if (!resolved.length) return "the cited probe was not recorded by this reviewer";
  const categories = criterionEvidenceCategories(criterion);
  const inspectable = categories.every((category) => INSPECTION_CATEGORIES.has(category));
  const qualifies = (probe: CitableProbe) => {
    if (probe.workspace?.kind !== "candidate" || probe.workspace.tree !== expectedTree || probe.exitCode === null || probe.timedOut) return false;
    // A met judgement rests only on a successful, non-trivial probe (or, for a documentation/maintainability criterion, a successful read of the relevant files); an unmet one may cite a failing probe, but not a bare exit status or listing for behavior.
    if (assessmentMet && !isEvidenceProbe(probe) && !(inspectable && probe.exitCode === 0 && isSourceInspection(probe.command))) return false;
    return categories.some((category) => category === "behavior"
      ? assessmentMet || (!isTrivialCommand(probe.command) && !isReadOnlyListing(probe.command))
      : CATEGORY_PROBES[category].test(probe.command));
  };
  // An ambiguous citation supports a met judgement only when every command it may name qualifies; for an unmet judgement any one suffices.
  const relevant = resolved.some((citation) => (assessmentMet ? citation.probes.every(qualifies) : citation.probes.some(qualifies)));
  return relevant ? undefined : `the cited probe does not assess the criterion's ${categories.join(" or ")} evidence`;
}

/** Names a probe may use to reach the repository: top-level files and directories, and their module stems. */
export function repositoryNames(workspaceDir: string): Set<string> {
  const names = new Set<string>();
  let entries: string[] = [];
  try {
    entries = readdirSync(workspaceDir).filter((name) => !name.startsWith(".") || name === ".github");
  } catch {
    return names;
  }
  for (const entry of entries) {
    names.add(entry);
    names.add(basename(entry, extname(entry)));
  }
  for (const nested of ["src", "lib", "app"]) {
    try {
      for (const entry of readdirSync(join(workspaceDir, nested))) names.add(basename(entry, extname(entry)));
    } catch {
      // absent
    }
  }
  return names;
}

/** Why the probe cannot exercise the repository at all, or undefined. */
export function probeScopeProblem(command: string, workspaceDir: string, extraNames: readonly string[] = []): string | undefined {
  if (isTrivialCommand(command)) return "the command only sets an exit status or prints text; it does not exercise the repository";
  if (/^\s*(?:test|\[)\s+-[efd]\s+[^;&|]+\s*\]?(?:\s*&&\s*(?:false|exit\s+1))?\s*$/.test(command)) {
    return "the command only checks whether a path exists; it does not verify required behavior";
  }
  const names = repositoryNames(workspaceDir);
  for (const extra of extraNames.filter(Boolean)) {
    names.add(extra);
    names.add(basename(extra, extname(extra)));
  }
  const tokens = command.split(/[^\w./-]+/).filter(Boolean);
  const touches = tokens.some((token) => {
    const clean = token.replace(/^\.\//, "").replace(/\/+$/, "");
    if (names.has(clean) || names.has(clean.split("/")[0]!) || names.has(clean.split(".")[0]!)) return true;
    return clean.includes("/") && existsSync(join(workspaceDir, clean));
  });
  // Test runners and build tools exercise the repository from its own configuration.
  const runner = /\b(pytest|unittest|tox|nox|npm|pnpm|yarn|npx|vitest|jest|mocha|cargo|go\s+test|make|gradle|mvn|dotnet|bundle|rake|rspec|mix|composer|phpunit|ctest)\b/.test(command);
  return touches || runner ? undefined : "the command names no file or module of the repository";
}

/** Why a failing probe's failure is explained by the probe itself rather than by the candidate, or undefined. */
export function probeErrorProblem(output: string, workspaceDir: string): string | undefined {
  // FNXC:AutonomousRunVerification 2026-12-21-12:38: independent review (R9): a bare ": not found" also matched the application's own messages ("Error: record not found"), discarding genuine failures; only a shell's own not-found line counts.
  // FNXC:AutonomousRunVerification 2026-12-21-18:23: re-review of R9: bash reports a missing command inside a script as "<script>: line N: <cmd>: command not found", which the narrowed pattern no longer matched.
  if (/^(?:\S*\/)?(?:ba|da|k|z)?sh: (?:line \d+: |\d+: )?[^\s:]+: (?:command )?not found\s*$|^zsh: command not found: \S+|^\S+: line \d+: [^\s:]+: command not found\s*$/m.test(output)) return "a command in the probe was not found";
  // FNXC:AutonomousRunReviewFindings 2026-12-24-11:37: N4 (live run 51557681503): a reproduction whose own `cd` fails (dash "can't cd to", exit 2) was confirmed whatever the candidate did; a shell's own cd failure is the probe's error, never candidate evidence.
  if (/^(?:\S*\/)?(?:ba|da|k)?sh: (?:line \d+: |\d+: )?cd: (?:can't cd to .*|.*: (?:No such file or directory|Not a directory))\s*$|^zsh:cd:\d+: (?:no such file or directory|not a directory): /m.test(output)) return "the probe changes into a directory that does not exist in the candidate copy";
  if (/can't open file|^(?:bash|sh|node): [^\n]*No such file or directory|^Error: Cannot find module '\/[^']+'/m.test(output)) return "the probe refers to a script that does not exist";
  // Python errors are blamed on the probe only when raised by its own inline code (innermost traceback frame <string>/<stdin>); the same error raised from repository code is a genuine candidate defect.
  const inline = (error: RegExp): RegExpMatchArray | undefined => {
    const at = output.search(error);
    if (at < 0) return undefined;
    const frame = [...output.slice(0, at).matchAll(/File "([^"]+)", line \d+/g)].at(-1)?.[1];
    return frame !== undefined && /^<(?:string|stdin)>$/.test(frame) ? output.slice(at).match(error) ?? undefined : undefined;
  };
  if (inline(/^(?:SyntaxError|IndentationError)\b/m)) return "the probe's own inline code has a syntax error";
  const missing = inline(/ModuleNotFoundError: No module named '([\w.]+)'/);
  const top = missing?.[1]!.split(".")[0];
  if (top !== undefined && !repositoryNames(workspaceDir).has(top)) return `the probe's inline code imports ${top}, which is not part of the repository`;
  return undefined;
}

const ZERO_TESTS = /collected 0 items|no tests ran|\bRan 0 tests?\b|No test files found|No tests found|\b0 passing\b|Tests:\s+0 total|running 0 tests/i;
/** Signs that at least one test ran: a nonzero count next to a runner's own wording. */
const SOME_TESTS = /collected [1-9]\d* items?|\bRan [1-9]\d* tests?\b|running [1-9]\d* tests?|\b[1-9]\d* (?:passed|passing|failed|failing)\b|Tests:\s+(?:\d+ \w+, )*[1-9]\d* (?:passed|failed)|Tests\s+[1-9]\d* (?:passed|failed)|test result: \w+\. [1-9]\d* passed/i;

/**
 * Test-runner output that reports zero tests collected or run, with nothing showing that any test ran.
 * FNXC:AutonomousRunVerification 2026-12-21-12:28: independent review (R5): a single zero marker misclassified real runs: `cargo test` prints "running 0 tests" for doc tests after the unit tests ran, and monorepo runners print "No test files found" for packages without tests while others ran.
 */
export function ranNoTests(output: string): boolean {
  return ZERO_TESTS.test(output) && !SOME_TESTS.test(output);
}

/**
 * Classify what a successful verifier actually demonstrates.
 * An operator-authorized custom command remains valid without a test count.
 * A compiler/linter is useful evidence, but it is never described as tests.
 * Unknown planner-generated commands do not become an independent pass just
 * because they exited zero.
 */
/** Explicit operator authorization survives resume; unknown legacy origin is
 * never guessed from a planner command. */
export function operatorVerifierAuthorized(
  persisted: "operator" | "planner" | "detected" | undefined,
  explicitCurrent: boolean,
): boolean {
  return persisted === "operator" || (persisted === undefined && explicitCurrent);
}

export type VerifyEvidenceKind = "tests" | "static" | "operator_custom" | "unsubstantiated";
export interface VerifyEvidence {
  kind: VerifyEvidenceKind;
  passed: boolean;
  testCountProven: boolean;
  reason?: string;
}
const TEST_COMMAND = /\b(?:pytest|unittest|vitest|jest|mocha|rspec|phpunit|ctest|nox|tox|pnpm(?:\s+(?:-r|--recursive|--filter\s+\S+))*\s+test|npm\s+(?:run\s+)?test|yarn\s+test|cargo\s+test|go\s+test|node\s+--test|dotnet\s+test|mvn\s+test|gradle\s+test)\b/i;
const STATIC_COMMAND = /\b(?:tsc|eslint|ruff|mypy|pyright|pylint|cargo\s+check|go\s+vet|pnpm\s+(?:run\s+)?(?:lint|typecheck|build)|npm\s+(?:run\s+)?(?:lint|typecheck|build)|yarn\s+(?:run\s+)?(?:lint|typecheck|build)|dotnet\s+build|mvn\s+compile|gradle\s+compile\w*|python\s+-m\s+compileall)\b/i;
const GO_TEST = /^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))/m;
const NODE_TEST = /^# tests\s+[1-9]\d*\s*$/m;
const PYTEST_SUMMARY = /\b[1-9]\d* passed\b/i;
// FNXC:AutonomousRunVerification 2026-12-24-09:47: rspec's passing summary ("3 examples, 0 failures") was not recognised, so a passing Ruby suite was refused as "no executed tests".
const OTHER_TEST_SUMMARY = /\bTests run:\s*[1-9]\d*\b|\bOK \([1-9]\d* tests?,|\b[1-9]\d* tests? completed,|\b[1-9]\d* examples?, 0 failures\b/i;
const EXPLICIT_TEST_FAILURES = /\b[1-9]\d*\s+(?:failed|failing)\b|\b(?:Failures|Errors):\s*[1-9]\d*\b|^\s*#\s*fail\s+[1-9]\d*\s*$/im;
/*
FNXC:AutonomousRunVerification 2026-12-24-09:44:
Verifier adequacy, extended (execution reliability sprint, DealSpec#23): planners routinely shorten output with a pipe (`2>&1 | tail -n 20`), which makes the pipeline exit with tail's status, and `|| true` does the same deliberately.
The runner's own failure summary then outranks the zero exit. EXPLICIT_TEST_FAILURES missed these real formats, so a failing suite verified as passed:
unittest `FAILED (failures=N, errors=N, unexpected successes=N)`, pytest `N error(s) in Xs` (collection/fixture errors), go `--- FAIL:` / `FAIL<TAB>pkg`, rspec `N examples, N failure(s)`.
Each pattern is anchored to the runner's summary shape so test names or application messages containing "error" or "FAIL" are not misread (negative controls in masked-verification.test.ts).
*/
const RUNNER_FAILURE_SUMMARIES = /^FAILED \((?:[^)\n]*\b)?(?:failures|errors|unexpected successes)=[1-9]\d*|^=*\s*(?:[^\n]*, )?[1-9]\d* errors? in \d+(?:\.\d+)?s\b|^--- FAIL: |^FAIL(?:\t|\s*$)|\b\d+ examples?, [1-9]\d* failures?\b/m;

export function classifyVerification(
  command: string, output: string, exitCode: number | null, timedOut: boolean, operatorAuthorized = false,
): VerifyEvidence {
  const successful = exitCode === 0 && !timedOut;
  if (!successful) return { kind: TEST_COMMAND.test(command) ? "tests" : STATIC_COMMAND.test(command) ? "static" : operatorAuthorized ? "operator_custom" : "unsubstantiated", passed: false, testCountProven: false };
  if (isTrivialCommand(command)) return { kind: "unsubstantiated", passed: false, testCountProven: false, reason: "the verifier only sets an exit status" };
  if (TEST_COMMAND.test(command)) {
    if (ranNoTests(output)) return { kind: "tests", passed: false, testCountProven: false, reason: "the test runner reports zero tests" };
    if (EXPLICIT_TEST_FAILURES.test(output) || RUNNER_FAILURE_SUMMARIES.test(output)) return { kind: "tests", passed: false, testCountProven: false, reason: "the runner reports failed tests even though its wrapper exited zero" };
    const observed = SOME_TESTS.test(output) || GO_TEST.test(output) || NODE_TEST.test(output) || PYTEST_SUMMARY.test(output) || OTHER_TEST_SUMMARY.test(output);
    if (!observed) return { kind: "tests", passed: false, testCountProven: false, reason: "test runner exited zero but did not report executed tests" };
    return { kind: "tests", passed: true, testCountProven: true };
  }
  if (STATIC_COMMAND.test(command)) return { kind: "static", passed: true, testCountProven: false, reason: "successful compilation/static analysis; not evidence of executed tests" };
  if (operatorAuthorized) return { kind: "operator_custom", passed: true, testCountProven: false, reason: "operator-authorized custom verifier exited successfully; test execution not established" };
  return { kind: "unsubstantiated", passed: false, testCountProven: false, reason: "planner-selected verifier exited zero without independently recognizable evidence" };
}
