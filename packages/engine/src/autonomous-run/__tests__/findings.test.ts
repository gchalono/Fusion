import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assessFindings, FINDINGS_GUIDE, formatFindingIssue, isResolvableJudgment, needsRecheck, parseFindings, recheckPrompt, validateFindings, type ReviewFinding } from "../findings.js";

/**
 * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
 * These cases test result classification, not isolation (sandbox.test.ts does that): they run in the OS sandbox where one exists and, on a host without one, through the explicit operator opt-in rather than being left unverified.
 */
const CLASSIFY = { allowUnsandboxed: true } as const;

const full = (over: Record<string, unknown> = {}) => ({
  id: "F-a", severity: "major", kind: "reproducible", criteria: [1], file: "calc.py", line: 3, summary: "add() wrong for negatives",
  expected: "add(-1, 1) == 0", actual: "-2", reproduction: "exit 1", acceptance: "add(-1, 1) returns 0", ...over,
});

describe("parseFindings", () => {
  it("returns undefined for a legacy verdict without a findings field", () => {
    expect(parseFindings(undefined, 3, 1)).toBeUndefined();
  });

  it("preserves malformed entries as blocking problems instead of dropping them", () => {
    const findings = parseFindings([null, "bad"], 3, 4)!;
    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.problems.length > 0)).toBe(true);
    expect(assessFindings(findings, []).grounds).toHaveLength(2);
  });

  it("does not treat a non-array findings payload as an empty approval", () => {
    const [finding] = parseFindings({ summary: "malformed" }, 3, 4)!;
    expect(finding!.problems).toContain("findings must be an array");
    expect(assessFindings([finding!], []).grounds).toHaveLength(1);
  });

  it("assigns unique controller ids per round and keeps the reviewer's label", () => {
    const findings = parseFindings([full(), full({ id: "F-b" })], 3, 2)!;
    expect(findings.map((f) => f.id)).toEqual(["R2-F1", "R2-F2"]);
    expect(findings[1]!.reviewerId).toBe("F-b");
    expect(findings[0]!.problems).toEqual([]);
    expect(findings[0]).toMatchObject({ severity: "major", kind: "reproducible", criteria: [1], file: "calc.py", line: 3, reproduction: "exit 1", escalate: false });
  });

  it("reports missing required fields per kind", () => {
    const [repro, judgment] = parseFindings([{ severity: "major", kind: "reproducible", summary: "s" }, { severity: "critical", kind: "judgment", summary: "s", file: "a.py", acceptance: "x" }], 2, 1)!;
    expect(repro!.problems).toEqual(expect.arrayContaining(["file missing", "acceptance criteria missing", "reproduction command missing", "expected behavior missing", "actual behavior missing"]));
    expect(judgment!.problems).toEqual(["evidence missing"]);
  });

  it("fails closed to major for a missing or unknown severity and drops out-of-range criteria", () => {
    const [missing, unknown] = parseFindings([full({ severity: undefined, criteria: [1, 9] }), full({ severity: "trivial" })], 3, 1)!;
    expect(missing!.severity).toBe("major");
    expect(missing!.criteria).toEqual([1]);
    expect(missing!.problems.join(" ")).toMatch(/severity missing.*criteria outside 1-3/);
    expect(unknown!.severity).toBe("major");
  });

  it("infers the kind from the presence of a reproduction", () => {
    const [a, b] = parseFindings([full({ kind: undefined }), full({ kind: undefined, reproduction: undefined, evidence: "e" })], 3, 1)!;
    expect(a!.kind).toBe("reproducible");
    expect(b!.kind).toBe("judgment");
  });
});

describe("validateFindings", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });
  const workspace = async () => {
    const dir = await mkdtemp(join(tmpdir(), "findings-ws-"));
    dirs.push(dir);
    await writeFile(join(dir, "value.txt"), "41\n");
    return dir;
  };
  const one = (over: Record<string, unknown>) => parseFindings([full(over)], 3, 1)!;

  it("confirms a reproduction that exits non-zero and refutes one that exits 0", async () => {
    const dir = await workspace();
    const [confirmed, refuted] = await validateFindings([...one({ reproduction: "grep -q 42 value.txt" }), ...one({ reproduction: "grep -q 41 value.txt" })], { workspaceDir: dir, ...CLASSIFY });
    expect(confirmed!.validation).toMatchObject({ status: "confirmed", exitCode: 1, timedOut: false });
    expect(refuted!.validation).toMatchObject({ status: "not_reproduced", exitCode: 0 });
  });

  it("runs reviewer commands in a disposable copy, never in the workspace", async () => {
    const dir = await workspace();
    await validateFindings(one({ reproduction: "echo tampered > value.txt; touch planted; exit 1" }), { workspaceDir: dir, ...CLASSIFY });
    expect(await readFile(join(dir, "value.txt"), "utf8")).toBe("41\n");
    expect(existsSync(join(dir, "planted"))).toBe(false);
  });

  it("does not pass credential-like environment variables to reviewer commands", async () => {
    const dir = await workspace();
    process.env.FUSION_FINDINGS_TEST_API_KEY = "secret-value";
    try {
      const [finding] = await validateFindings(one({ reproduction: 'test -f value.txt && test -z "$FUSION_FINDINGS_TEST_API_KEY"' }), { workspaceDir: dir, ...CLASSIFY });
      expect(finding!.validation).toMatchObject({ status: "not_reproduced" });
    } finally {
      delete process.env.FUSION_FINDINGS_TEST_API_KEY;
    }
  });

  /*
  FNXC:AutonomousRunReviewFindings 2026-12-24-11:37:
  N4 (DealSpec#23 8030217447, live run 51557681503): reviewer reproductions began with `cd <the reviewer's own review copy>`, which does not exist in the fresh validation copy; dash printed "can't cd to" and exited 2, so every such finding was "confirmed" whatever the candidate did.
  References to a controller review copy (a fusion-review-<random>/work directory under the temp root) now point at the validation copy, and a probe whose own `cd` fails is not evidence.
  */
  it("runs a reproduction written against the reviewer's review copy on the validation copy, so the candidate decides (N4)", async () => {
    const dir = await workspace();
    const reviewCopy = join(tmpdir(), "fusion-review-AbC123", "work");
    const [passes, fails] = await validateFindings([...one({ reproduction: `cd ${reviewCopy} && grep -qx 41 value.txt` }), ...one({ reproduction: `cd '${reviewCopy}/' && grep -qx 42 ${reviewCopy}/value.txt` })], { workspaceDir: dir, ...CLASSIFY });
    expect(passes!.validation).toMatchObject({ status: "not_reproduced", exitCode: 0 });
    expect(fails!.validation).toMatchObject({ status: "confirmed", exitCode: 1 });
    // The recorded command is the reviewer's own text.
    expect(passes!.validation?.command).toContain(reviewCopy);
  });

  it("does not confirm a finding whose reproduction fails only because its own cd target does not exist (N4)", async () => {
    const dir = await workspace();
    const [finding] = await validateFindings(one({ reproduction: "cd /nonexistent-fusion-dir/work && grep -qx 42 value.txt" }), { workspaceDir: dir, ...CLASSIFY });
    expect(finding!.validation).toMatchObject({ status: "unverified", meaningless: true });
    expect(finding!.validation?.note).toMatch(/directory/);
  });

  it("treats a command that cannot be found or executed as unverified, not confirmed", async () => {
    const dir = await workspace();
    const [finding] = await validateFindings(one({ reproduction: "no-such-tool-xyz value.txt" }), { workspaceDir: dir, ...CLASSIFY });
    expect(finding!.validation).toMatchObject({ status: "unverified", exitCode: 127 });
  });

  it("treats a timeout as unverified (fail closed)", async () => {
    const dir = await workspace();
    const [finding] = await validateFindings(one({ reproduction: "sleep 5; grep -q 42 value.txt" }), { workspaceDir: dir, timeoutMs: 200, ...CLASSIFY });
    expect(finding!.validation).toMatchObject({ status: "unverified", timedOut: true });
  });

  it("caps reproductions per round; the rest stay unverified without running", async () => {
    const dir = await workspace();
    const calls: string[] = [];
    const run = async (command: string) => { calls.push(command); return { command, exitCode: 1, timedOut: false, output: "", durationMs: 1 }; };
    const findings = await validateFindings(parseFindings([full({ reproduction: "grep a value.txt" }), full({ reproduction: "grep b value.txt" }), full({ reproduction: "grep c value.txt" })], 3, 1)!, { workspaceDir: dir, maxRuns: 2, run });
    expect(calls).toEqual(["grep a value.txt", "grep b value.txt"]);
    expect(findings.map((f) => f.validation!.status)).toEqual(["confirmed", "confirmed", "unverified"]);
  });

  it("does not execute minor or judgment findings", async () => {
    const dir = await workspace();
    const calls: string[] = [];
    const run = async (command: string) => { calls.push(command); return { command, exitCode: 1, timedOut: false, output: "", durationMs: 1 }; };
    const findings = await validateFindings(parseFindings([full({ severity: "minor" }), full({ kind: "judgment", evidence: "e" })], 3, 1)!, { workspaceDir: dir, run });
    expect(calls).toEqual([]);
    expect(findings.map((f) => f.validation!.status)).toEqual(["not_required", "not_required"]);
  });
});

const finding = (over: Partial<ReviewFinding>): ReviewFinding => ({ id: "R1-F1", severity: "major", kind: "reproducible", criteria: [1], summary: "s", escalate: false, problems: [], ...over });

describe("assessFindings", () => {
  it("keeps confirmed and unverified reproductions and judgment findings as grounds, excludes refuted ones", () => {
    const a = assessFindings([
      finding({ id: "c", validation: { status: "confirmed" } }),
      finding({ id: "u", validation: { status: "unverified" } }),
      finding({ id: "r", criteria: [2], validation: { status: "not_reproduced" } }),
      finding({ id: "j", kind: "judgment", criteria: [3], validation: { status: "not_required" } }),
      finding({ id: "m", severity: "minor", validation: { status: "not_required" } }),
    ], [1, 2, 3]);
    expect(a.grounds.map((f) => f.id)).toEqual(["c", "u", "j"]);
    expect(a.refuted.map((f) => f.id)).toEqual(["r"]);
    expect(a.advisory.map((f) => f.id)).toEqual(["m"]);
    expect(a.unsubstantiatedCriteria).toEqual([2]);
    expect(a.uncoveredCriteria).toEqual([]);
    expect(needsRecheck(a)).toBe(true);
  });

  it("separates escalations and reports uncovered criteria and malformed findings", () => {
    const a = assessFindings([finding({ id: "e", kind: "judgment", escalate: true, validation: { status: "not_required" } }), finding({ id: "x", criteria: [1], problems: ["file missing"], validation: { status: "not_required" } })], [1, 4]);
    expect(a.escalations.map((f) => f.id)).toEqual(["e"]);
    expect(a.grounds.map((f) => f.id)).toEqual(["x"]);
    expect(a.uncoveredCriteria).toEqual([4]);
    expect(a.problems).toEqual(["x: file missing"]);
  });

  it("needs no re-check when every finding is substantiated and covers the unmet criteria", () => {
    expect(needsRecheck(assessFindings([finding({ validation: { status: "confirmed" } })], [1]))).toBe(false);
    // A probe that is not evidence earns the re-check.
    const meaningless = assessFindings([finding({ validation: { status: "unverified", note: "not evidence: the command names no file or module of the repository", meaningless: true } })], [1]);
    expect(meaningless.problems).toEqual(["R1-F1: the reproduction is not evidence: the command names no file or module of the repository"]);
    expect(needsRecheck(meaningless)).toBe(true);
  });
});

describe("prompts", () => {
  it("the re-check prompt quotes the controller's observation of a refuted reproduction", () => {
    const a = assessFindings([finding({ id: "R1-F1", summary: "wrong sum", validation: { status: "not_reproduced", command: "python3 t.py", exitCode: 0, outputTail: "ok 5" } })], [1]);
    const prompt = recheckPrompt(a);
    expect(prompt).toContain("R1-F1");
    expect(prompt).toContain("`python3 t.py` EXITED 0");
    expect(prompt).toContain("ok 5");
  });

  it("formats a confirmed ground with location, expected/actual, observation and acceptance", () => {
    const issue = formatFindingIssue(finding({ id: "R2-F1", file: "calc.py", line: 3, expected: "0", actual: "-2", acceptance: "add(-1,1)==0", validation: { status: "confirmed", command: "t", exitCode: 1, outputTail: "AssertionError" } }));
    expect(issue).toContain("[R2-F1 major, criteria 1] calc.py:3 s");
    expect(issue).toContain("Expected: 0. Actual: -2.");
    expect(issue).toContain("confirmed by the controller, exit 1");
    expect(issue).toContain("AssertionError");
    expect(issue).toContain("Done when: add(-1,1)==0");
  });
});

/*
FNXC:AutonomousRunReviewFindings 2026-12-25-01:42:
L1 classifier: verification wording (tests, coverage, boundary cases, unverified behavior) makes an escalated judgment technically resolvable; any decision wording keeps it an operator decision, and a judgment naming no criterion stays one (fail closed).
*/
describe("isResolvableJudgment (L1)", () => {
  const j = (summary: string, over: Partial<ReviewFinding> = {}) => ({ kind: "judgment" as const, criteria: [3], summary, evidence: undefined, acceptance: undefined, ...over });
  it.each([
    "Tests do not cover every required negative and boundary case",
    "The empty-input path is untested",
    "Edge cases for malformed rows are not verified",
    "No test demonstrates the error exit code",
  ])("treats %j as technically resolvable", (summary) => expect(isResolvableJudgment(j(summary))).toBe(true));
  it.each([
    "Storing the value in plain text conflicts with the deployment policy",
    "Test coverage of the authentication bypass is a security decision",
    "Whether to include personal data in the export is a product choice",
    "The two requirements are ambiguous about rounding; the operator must decide",
    "The architecture is hard to maintain",
  ])("keeps %j an operator decision", (summary) => expect(isResolvableJudgment(j(summary))).toBe(false));
  it("fails closed without criteria and for reproducible findings", () => {
    expect(isResolvableJudgment(j("Tests are missing", { criteria: [] }))).toBe(false);
    expect(isResolvableJudgment(j("Tests are missing", { kind: "reproducible" }))).toBe(false);
  });
  it("reads decision wording in the evidence and acceptance too", () => {
    expect(isResolvableJudgment(j("Tests are missing", { evidence: "Which inputs to reject is a policy question." }))).toBe(false);
  });
  it("tells the reviewer that missing tests are not operator decisions", () => {
    expect(FINDINGS_GUIDE).toContain("Missing or insufficient tests, coverage gaps and unverified behavior are never operator decisions");
  });
});

/*
FNXC:AutonomousRunReviewFindings 2026-12-25-02:00:
L3 (DealSpec#23 8052296740): a reviewer's executable check establishes observed behavior, not that the behavior violates the specification. The reviewer states the verbatim requirement its expectation rests on ("basis"); the coder is told which findings quote one and which do not, and that a reading the task does not settle is disputed, not coded.
*/
describe("normative basis of a confirmed finding (L3)", () => {
  const confirmed = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({ id: "R1-F1", severity: "major", kind: "reproducible", criteria: [1], file: "m.py", summary: "mean not rounded", expected: "1.50", actual: "1.5", reproduction: "false", acceptance: "two decimals", escalate: false, problems: [], validation: { status: "confirmed", command: "false", exitCode: 1, outputTail: "" }, ...over });
  it("parses the reviewer's verbatim basis", () => {
    const [f] = parseFindings([{ ...full(), basis: "Print the mean rounded to two decimals." }], 1, 3) ?? [];
    expect(f!.basis).toBe("Print the mean rounded to two decimals.");
  });
  it("tells the coder a confirmed finding without a quoted requirement is reproduced behavior, not an established violation", () => {
    const issue = formatFindingIssue(confirmed({ normative: "unestablished" }));
    expect(issue).toContain("Reproducibility is not normative correctness");
    expect(issue).toContain("quotes no requirement text");
    expect(issue).toContain("dispute it");
  });
  it("shows the quoted requirement as the reviewer's reading, still disputable", () => {
    const issue = formatFindingIssue(confirmed({ basis: "Print the mean rounded to two decimals.", normative: "quoted" }));
    expect(issue).toContain('Requirement it rests on (verbatim): "Print the mean rounded to two decimals."');
    expect(issue).not.toContain("quotes no requirement text");
  });
  it("asks the reviewer for the basis", () => expect(FINDINGS_GUIDE).toContain('"basis"'));
});
