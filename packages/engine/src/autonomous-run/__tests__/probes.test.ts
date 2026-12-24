/**
 * FNXC:AutonomousRunProbes 2026-12-21-11:18:
 * Audit finding "meaningless verification probes", reproduced against the integration stack: `false` and `exit 1` confirmed a reviewer finding, `true` refuted one, a probe that crashed on its own inline typo confirmed one, a planner `verifyCommand: "true"` passed verification, and a test run that collected no tests passed verification.
 * Each case here must stay unverified / not passed; a probe that exercises the repository must still confirm or refute.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { parseFindings, validateFindings } from "../findings.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { isTrivialCommand, probeErrorProblem, probeScopeProblem, ranNoTests, isEvidenceProbe, isReadOnlyListing, reviewerProbeTarget } from "../probes.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

/**
 * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
 * These cases test result classification, not isolation (sandbox.test.ts does that): they run in the OS sandbox where one exists and, on a host without one, through the explicit operator opt-in rather than being left unverified.
 */
const CLASSIFY = { allowUnsandboxed: true } as const;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "fusion-probes-ws-"));
  writeFileSync(join(dir, "value.txt"), "41\n");
  writeFileSync(join(dir, "calc.py"), "def add(a, b):\n    return a - b\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "money.py"), "X = 1\n");
  return dir;
}

describe("probe heuristics", () => {
  it("labels probes of the candidate and the mounted base reference by their target", () => {
    expect(reviewerProbeTarget("python3 -m unittest discover -v", "/tmp/fusion-review/work", ["/tmp/fusion-review/base"])).toBe("candidate");
    expect(reviewerProbeTarget("python3 ../base/tests/test_cli.py", "/tmp/fusion-review/work", ["/tmp/fusion-review/base"])).toBe("base_reference");
    expect(reviewerProbeTarget("git -C /tmp/fusion-review/base status --short", "/tmp/fusion-review/work", ["/tmp/fusion-review/base"])).toBe("base_reference");
  });
  it.each(["test -f fixture.py", "test -f fixture.py && false", "[ -e fixture.py ] && exit 1"])("rejects existence-only probe %j", (command) => {
    const dir = workspace();
    expect(probeScopeProblem(command, dir)).toMatch(/only checks whether a path exists/);
  });

  it.each(["true", "false", ":", "exit 1", "exit", "echo FAIL; exit 1", "printf x && false", "sleep 1 || exit 3", "(exit 1)"])("classifies %j as trivial", (command) => {
    expect(isTrivialCommand(command)).toBe(true);
  });

  it.each(["grep -qx 42 value.txt", "python -c 'import calc; assert calc.add(1, 1) == 2'", "test -f value.txt && grep 42 value.txt", "pytest -q"])("does not classify %j as trivial", (command) => {
    expect(isTrivialCommand(command)).toBe(false);
  });

  it("rejects probes that cannot reach the repository and accepts ones that can", () => {
    const dir = workspace();
    for (const command of ["false", "exit 1", "true", "echo broken; exit 1", "test 1 -eq 2", "[ 1 = 2 ]", "curl -fsS https://example.invalid", "python -c 'import json; assert False'"]) {
      expect(probeScopeProblem(command, dir), command).toBeDefined();
    }
    for (const command of ["grep -qx 42 value.txt", "python -c 'import calc; assert calc.add(1, 1) == 2'", "python -c 'from money import X'", "cat ./src/money.py", "pytest -q tests", "npm test"]) {
      expect(probeScopeProblem(command, dir), command).toBeUndefined();
    }
    expect(probeScopeProblem("python -m newmod", dir, ["newmod.py"])).toBeUndefined();
    // A finding about a missing file names that file; the finding's own file counts as part of the repository.
    expect(probeScopeProblem("grep -q Added CHANGELOG.md", dir, ["CHANGELOG.md"])).toBeUndefined();
    // Existence alone verifies no behavior (72757261e), even for a repository file or the finding's own file.
    expect(probeScopeProblem("test -f value.txt", dir)).toMatch(/only checks whether a path exists/);
    expect(probeScopeProblem("test -f CHANGELOG.md", dir, ["CHANGELOG.md"])).toMatch(/only checks whether a path exists/);
  });

  it("blames the probe only for failures its own code causes", () => {
    const dir = workspace();
    const inline = (error: string) => `Traceback (most recent call last):\n  File "<string>", line 1, in <module>\n${error}\n`;
    expect(probeErrorProblem(inline("NameError: name 'clac' is not defined"), dir)).toBeUndefined();
    expect(probeErrorProblem('  File "<string>", line 1\n    import calc assert\n                ^\nSyntaxError: invalid syntax\n', dir)).toMatch(/syntax error/);
    expect(probeErrorProblem(inline("ModuleNotFoundError: No module named 'numpyy'"), dir)).toMatch(/imports numpyy/);
    expect(probeErrorProblem(inline("ModuleNotFoundError: No module named 'calc'"), dir)).toBeUndefined();
    // Raised from repository code: a genuine candidate defect, not the probe's fault.
    const fromRepo = (error: string) => `Traceback (most recent call last):\n  File "<string>", line 1, in <module>\n  File "/w/calc.py", line 2, in <module>\n    x\n${error}\n`;
    expect(probeErrorProblem(fromRepo("ModuleNotFoundError: No module named 'numpy'"), dir)).toBeUndefined();
    expect(probeErrorProblem(fromRepo("SyntaxError: invalid syntax"), dir)).toBeUndefined();
    expect(probeErrorProblem("bash: line 1: pytset: command not found\n", dir)).toMatch(/not found/);
    expect(probeErrorProblem("python3: can't open file '/w/check.py': [Errno 2] No such file or directory\n", dir)).toMatch(/script that does not exist/);
    expect(probeErrorProblem("AssertionError: add(1, 1) returned 0\n", dir)).toBeUndefined();
    expect(probeErrorProblem("sh: 1: pytset: not found\n", dir)).toMatch(/not found/);
    expect(probeErrorProblem("/bin/sh: line 3: jq: command not found\n", dir)).toMatch(/not found/);
    // N4: a probe whose own cd fails (dash, bash, zsh wording) shows nothing about the candidate.
    expect(probeErrorProblem("/bin/sh: 1: cd: can't cd to /tmp/fusion-review-x/work\n", dir)).toMatch(/directory/);
    expect(probeErrorProblem("bash: line 1: cd: /tmp/r/work: No such file or directory\n", dir)).toMatch(/directory/);
    expect(probeErrorProblem("zsh:cd:1: no such file or directory: /tmp/r\n", dir)).toMatch(/directory/);
    expect(probeErrorProblem("Error: could not cd to the output directory\n", dir)).toBeUndefined();
    expect(probeErrorProblem("zsh: command not found: pytset\n", dir)).toMatch(/not found/);
    // Re-review R9: a script's own missing command is the probe's fault, wherever the script lives.
    expect(probeErrorProblem("./run.sh: line 3: pytest: command not found\n", dir)).toMatch(/not found/);
    expect(probeErrorProblem("/w/scripts/check.sh: line 12: jq: command not found\n", dir)).toMatch(/not found/);
    // The application's own messages are genuine failures, not the probe's fault.
    expect(probeErrorProblem("Error: record not found\n", dir)).toBeUndefined();
    expect(probeErrorProblem("calc: subcommand 'mul': command not found\n", dir)).toBeUndefined();
    expect(probeErrorProblem("GET /items/7: not found\n", dir)).toBeUndefined();
  });

  it.each(["collected 0 items", "Ran 0 tests in 0.000s", "No test files found, exiting with code 0", "running 0 tests", "Tests:       0 total"])("recognizes %j as a run without tests", (output) => {
    expect(ranNoTests(output)).toBe(true);
  });

  it("does not mistake a real test run for an empty one", () => {
    expect(ranNoTests("collected 10 items\n10 passed in 0.1s")).toBe(false);
    expect(ranNoTests("Ran 10 tests in 0.010s\nOK")).toBe(false);
  });

  it.each([
    ["cargo test with empty doc tests", "running 3 tests\ntest a ... ok\n\ntest result: ok. 3 passed; 0 failed; 0 ignored\n\n   Doc-tests calc\n\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed\n"],
    ["a monorepo where one package has no tests", "packages/a: No test files found, exiting with code 0\npackages/b:  Test Files  2 passed (2)\npackages/b:       Tests  14 passed (14)\n"],
    ["jest with some suites empty", "No tests found related to files changed\nTests:       1 skipped, 4 passed, 5 total\n"],
    ["mocha", "  0 passing (in suite a)\n  7 passing (12ms)\n"],
  ])("does not call %s a run without tests", (_name, output) => {
    expect(ranNoTests(output)).toBe(false);
  });
});

describe("validateFindings: meaningless probes are neither confirmation nor refutation", () => {
  const finding = (reproduction: string) => ({ id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "calc.py", line: 2, summary: "add subtracts", expected: "2", actual: "0", reproduction, acceptance: "add(1, 1) == 2", escalate: false });

  it.each(["false", "exit 1", "echo FAIL; exit 1", "true"])("does not run %j and leaves it unverified", async (reproduction) => {
    const calls: string[] = [];
    const run = async (command: string) => { calls.push(command); return { command, exitCode: 1, timedOut: false, output: "", durationMs: 1 }; };
    const [validated] = await validateFindings(parseFindings([finding(reproduction)], 3, 1)!, { workspaceDir: workspace(), run });
    expect(calls).toEqual([]);
    expect(validated!.validation).toMatchObject({ status: "unverified", meaningless: true });
  });

  it("leaves a probe that failed on its own inline typo unverified", async () => {
    const [validated] = await validateFindings(parseFindings([finding("python3 -c 'import calc, numpyy_missing_xyz; assert calc.add(1, 1) == 2'")], 3, 1)!, { workspaceDir: workspace(), ...CLASSIFY });
    expect(validated!.validation).toMatchObject({ status: "unverified", meaningless: true });
    expect(validated!.validation!.note).toMatch(/not evidence: .*numpyy_missing_xyz/);
  });

  it("still confirms a failing probe that exercises the repository, and refutes a passing one", async () => {
    const dir = workspace();
    const [confirmed, refuted] = await validateFindings(parseFindings([finding("python3 -c 'import calc; assert calc.add(1, 1) == 2'"), finding("python3 -c 'import calc; assert calc.add(1, 1) == 0'")], 3, 1)!, { workspaceDir: dir, ...CLASSIFY });
    expect(confirmed!.validation).toMatchObject({ status: "confirmed", exitCode: 1 });
    expect(confirmed!.validation!.meaningless).toBeUndefined();
    expect(refuted!.validation).toMatchObject({ status: "not_reproduced", exitCode: 0 });
  });
});

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const CRITERIA = ["value.txt contains 42", ...STANDARD_CRITERIA];
const approve = json({ verdict: "approve", summary: "ok", criteria: CRITERIA.map((_, i) => ({ id: i + 1, met: true, evidence: "e" })), findings: [] });

async function run(verifyCommand: string) {
  const events: string[] = [];
  const fx = valueFixture({ criteria: [CRITERIA[0]!], bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-probes-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, maxRepairIterations: 1,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async () => {
        if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: [CRITERIA[0]], verifyCommand, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        return { text: approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, events };
}

describe("pipeline: verification must demonstrate something", () => {
  it("drops a planner verify command that only sets an exit status", async () => {
    const r = await run("true");
    expect(r.events.some((e) => e.startsWith("verify-rejected:") && e.includes("`true`"))).toBe(true);
    expect(r.state.verifications).toEqual([]);
    expect(r.events.some((e) => e.startsWith("verify-passed:"))).toBe(false);
  });

  it("does not count a verify run that collected no tests as passing", async () => {
    const r = await run("grep -q 42 value.txt && echo 'collected 0 items'");
    expect(r.state.verifications.length).toBeGreaterThan(0);
    expect(r.state.verifications[0]).toMatchObject({ passed: false, exitCode: 0, noTests: true });
    expect(r.state.verifications.some((v) => v.passed)).toBe(false);
    expect(r.state.outcome).not.toBe("success");
  });
});

describe("reviewer evidence probes (Claude-3 run 51314230674)", () => {
  const probe = (command: string, exitCode: number | null = 0, timedOut = false) => ({ command, exitCode, timedOut });

  it("accepts a successful probe that exercises behavior, including a negative probe that checks the rejection itself", () => {
    expect(isEvidenceProbe(probe("python3 -c 'import calc; print(calc.subtract(5, 3))'"))).toBe(true);
    expect(isEvidenceProbe(probe("node --test test/api.test.js"))).toBe(true);
    expect(isEvidenceProbe(probe(`test "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH localhost:3000/api/expenses/1 -d '{"id":9}')" = 400`))).toBe(true);
  });

  it("refuses a cited probe that failed or timed out", () => {
    expect(isEvidenceProbe(probe("python3 -c 'import calc; raise SystemExit(3)'", 3))).toBe(false);
    expect(isEvidenceProbe(probe("node --test", null, true))).toBe(false);
    expect(isEvidenceProbe(probe("node --test", 0, true))).toBe(false);
  });

  it("refuses listings, file dumps and exit-status commands", () => {
    for (const command of ["ls -la", "cat src/router.js", "cd src && ls", "find . -name '*.js' | wc -l", "head -n 40 README.md; tail test/api.test.js", "echo ok", "true"]) {
      expect(isEvidenceProbe(probe(command)), command).toBe(false);
    }
    expect(isReadOnlyListing("ls -la && node -e 'require(\"./calc\")'")).toBe(false);
  });
});
