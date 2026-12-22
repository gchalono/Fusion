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
