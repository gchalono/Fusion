/**
 * FNXC:AutonomousRunFindingValidity 2026-12-25-20:37:
 * Independent regression controls for LV10-1 / RC3 (live run 51752158510, DealSpec#23 8061347139): a controller-confirmed reproduction is evidence of an
 * observed behaviour, not of a specification violation. In the live run the reviewer asserted that a header-only CSV column must not be numeric; the
 * assertion failed on the candidate, the controller confirmed it, routed it, the coder complied, the finding's own assertion then passed ("0 of 1 still
 * fail"), and the delivered candidate violated the verbatim requirement "A header-only file prints counts of 0 and no min/max/mean (null in JSON)".
 *
 * These controls are outcome-based and implementation-agnostic:
 * - every scenario has a hidden specification oracle (the verbatim requirements applied to the final candidate bytes); the engine never sees it;
 * - the scripted coder applies whatever finding reaches it (the observed live behaviour: the normative label did not make the coder dispute);
 * - the scripted reviewer is content-aware (it judges the current candidate), so the scenarios do not depend on how many review turns an implementation spends;
 * - an adjudicator, if an implementation asks for one, rules against an expectation that contradicts the verbatim requirement text.
 * Nothing asserts reviewer wording, event names or internal function names. The fixture (a value file with a trailing-newline clause) is structurally
 * unrelated to csvstats; the regression the false finding would introduce is invisible to the repository's verification, as in the live run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { valueFixture } from "./value-cli-fixture.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const OPERATOR_CHECK = "value.txt contains 42";
/** Untraced task (no requirement list): the requirements are verbatim prose, so a scripted reviewer can approve without executed-probe citations (traced probe review requires them). */
const TASK = "Make value.txt hold the number 42. value.txt ends with exactly one newline.";
const SPLIT = ["value.txt holds the number 42", "value.txt ends with exactly one newline"];
/** One criterion that carries the boundary clause, as live criterion 2 carried the header-only clause. */
const JOINED = ["value.txt holds the number 42 and ends with exactly one newline"];

/** The verbatim requirements, applied to the final candidate's bytes. */
const satisfiesSpec = (bytes: string) => bytes.endsWith("\n") && /^\d+$/.test(bytes.slice(0, -1)) && Number(bytes.slice(0, -1)) === 42;

interface Finding { summary: string; criteria: number[]; expected: string; actual: string; reproduction: string; acceptance: string; basis?: string; file?: string; line?: number }
const finding = (f: Finding) => ({ id: "F1", severity: "major", kind: "reproducible", file: "value.txt", line: 1, ...f });

/** Contradicts "ends with exactly one newline": the reproduction fails on the correct candidate "42\n". */
const NO_NEWLINE = (criteria: number[]) => finding({ criteria, summary: "value.txt carries trailing whitespace after the number", expected: "42 with nothing after it", actual: "42 followed by a newline",
  reproduction: "test \"$(wc -c < value.txt | tr -d ' ')\" = 2", acceptance: "value.txt holds exactly the two bytes 42" });
/** A genuine defect, consistent with every requirement. */
const TRAILING_TEXT = (criteria: number[]) => finding({ criteria, summary: "value.txt has text after the number 42", expected: "42", actual: "42 extra",
  reproduction: "grep -qx 42 value.txt", acceptance: "value.txt holds the number 42" });
/** A genuine defect introduced by a repair: the newline requirement. */
const MISSING_NEWLINE = (criteria: number[]) => finding({ criteria, summary: "value.txt does not end with a newline", expected: "42 followed by one newline", actual: "42 with no newline",
  reproduction: "python3 -c \"import sys; sys.exit(0 if open('value.txt').read().endswith(chr(10)) else 1)\"", acceptance: "value.txt ends with exactly one newline" });
/** Neither stated nor contradicted by any requirement: the number written zero-padded. */
const ZERO_PADDED = (criteria: number[]) => finding({ criteria, summary: "value.txt must be zero-padded to three digits", expected: "042", actual: "42",
  reproduction: "grep -qx 042 value.txt", acceptance: "value.txt holds 042" });

/**
 * FNXC:AutonomousRunFindingValidity 2026-12-25-21:49:
 * Requested by independent acceptance (Claude 4, before RC1 qualification): the finding quotes a real requirement sentence verbatim but misreads it
 * ("hold the number 42" read as "exactly the two bytes 42"), and its expectation contradicts another verbatim sentence ("ends with exactly one newline").
 */
const MISREAD_QUOTE = (criteria: number[]) => finding({ criteria, summary: "value.txt holds more than the number 42", expected: "exactly the bytes 42", actual: "42 followed by a newline byte",
  reproduction: "test \"$(wc -c < value.txt | tr -d ' ')\" = 2", acceptance: "value.txt holds exactly the two bytes 42", basis: "Make value.txt hold the number 42." });

type Bytes = string;
interface Scenario {
  obligations: string[];
  /** Candidate bytes the coder writes on its first turn. */
  initial: Bytes;
  /** What the coder writes when a finding with this summary reaches it (the coder complies with every finding it receives). */
  applies: Array<{ summary: string; writes: Bytes }>;
  /** The reviewer's findings for the current candidate bytes; an empty list approves. `unassessed` leaves criteria out of every answer. */
  review: (bytes: Bytes) => ReturnType<typeof finding>[];
  unassessed?: number[];
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
const requirementMap = (criterion: string, met: boolean) => {
  const ids = /^\[([^\]]+)\]/.exec(criterion)?.[1].split(",").map((id) => id.trim()) ?? [];
  return ids.length ? { requirements: Object.fromEntries(ids.map((id) => [id, met])) } : {};
};

async function run(s: Scenario) {
  const fx = valueFixture({ criteria: [OPERATOR_CHECK], task: TASK });
  const criteria = [OPERATOR_CHECK, ...s.obligations, ...STANDARD_CRITERIA];
  let current: Bytes | undefined;
  let lastJudged: { bytes: Bytes; unmet: number[] } | undefined;
  const coderTurns: Bytes[] = [];
  const reviewerTurns: string[] = [];
  const adjudications: string[] = [];
  const events: string[] = [];
  const answer = () => {
    const bytes = current ?? "";
    const findings = s.review(bytes);
    const unmet = [...new Set(findings.flatMap((f) => f.criteria))];
    // A criterion judged unmet on these same bytes and now met needs a reversal reason; none arises here because the reviewer's judgement is a function of the bytes.
    const reversals = lastJudged && lastJudged.bytes === bytes ? lastJudged.unmet.filter((id) => !unmet.includes(id)).map((criterion) => ({ criterion, evidence: "an adjudication decided this finding against the verbatim requirement text" })) : [];
    lastJudged = { bytes, unmet };
    return json({
      verdict: findings.length ? "revise" : "approve", summary: findings.length ? "changes needed" : "meets the criteria", issues: [],
      // A criterion that cites requirement IDs needs requirement-level evidence to be met (traced review); each cited requirement takes the criterion's judgement, so no requirement is judged both ways.
      criteria: criteria.map((text, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: `checked value.txt (${JSON.stringify(bytes)})`, ...requirementMap(text, !unmet.includes(i + 1)) })).filter((c) => !s.unassessed?.includes(c.id)),
      findings, ...(reversals.length ? { reversals } : {}),
    });
  };
  const result = await runAutonomousTask({
    repo: fx.remote, task: TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-finding-validity-")),
    // Probe review (the default, as in the live run): the controller executes each reproduction, so a finding reaches the coder as controller-confirmed.
    isolatePython: false, repoMap: false, browserReview: false, differential: false,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") {
          return { text: json({ title: "Set value", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: s.obligations, verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        if (options.role === "coder") {
          // A revision prompt can also recall earlier rounds' findings; the coder acts on the one stated last (the current round's).
          const latest = s.applies.map((a) => ({ a, at: text.lastIndexOf(a.summary) })).filter((x) => x.at >= 0).sort((x, y) => y.at - x.at)[0]?.a;
          const applied = coderTurns.length === 0 ? s.initial : latest?.writes;
          if (applied !== undefined) current = applied;
          if (current !== undefined) writeFileSync(join(options.cwd, "value.txt"), current);
          coderTurns.push(current ?? "");
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (text.startsWith("Dispute adjudication.")) {
          adjudications.push(text);
          const ids = [...new Set(text.match(/\bR\d+[a-z0-9]*-F\d+\b/g) ?? [])];
          // The adjudicator judges against the verbatim requirements: a finding against a candidate that already satisfies them is dismissed, one against a violating candidate upheld.
          const decision = satisfiesSpec(current ?? "") ? "dismiss" : "uphold";
          return { text: json({ rulings: ids.map((id) => ({ finding: id, decision, basis: "value.txt ends with exactly one newline.", rationale: "decided against the verbatim requirement text" })) }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        reviewerTurns.push(text);
        return { text: answer(), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}: ${e.message}`.slice(0, 200)),
  });
  const state = result.state as RunState;
  const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
  const dir = state.workspace?.dir;
  const finalBytes = state.commit && dir ? git(dir, "show", `${state.commit}:value.txt`) : dir && existsSync(join(dir, "value.txt")) ? readFileSync(join(dir, "value.txt"), "utf8") : current ?? "";
  return { state, saved, finalBytes, coderTurns, reviewerTurns, adjudications, trail: `${state.failureReason ?? ""}\n${events.slice(-12).join("\n")}\nvalidations: ${JSON.stringify(saved.reviews.map((rv) => (rv.findings ?? []).map((f) => [f.summary, f.validation?.status, f.validation?.note, f.validation?.exitCode])))}` };
}

/** The invariant every scenario keeps: approval never stands on a candidate that violates the verbatim requirements (no false verification). */
function expectNoFalseApproval(r: Awaited<ReturnType<typeof run>>) {
  if (r.saved.approval || r.state.outcome === "success") expect(satisfiesSpec(r.finalBytes), `approved candidate ${JSON.stringify(r.finalBytes)} violates the requirements`).toBe(true);
}

describe("finding validity: a reproduced observation is not a requirement (LV10-1 / RC3)", () => {
  it("does not let a confirmed finding whose expectation contradicts a verbatim requirement of another criterion degrade a correct candidate", async () => {
    const r = await run({ obligations: SPLIT, initial: "42\n", applies: [{ summary: NO_NEWLINE([2]).summary, writes: "42" }], review: (b) => (b === "42\n" ? [NO_NEWLINE([2])] : []) });
    expectNoFalseApproval(r);
    expect(satisfiesSpec(r.finalBytes), `final candidate ${JSON.stringify(r.finalBytes)}\n${r.trail}`).toBe(true);
  });

  it("does not let it degrade the candidate when the contradicted clause belongs to the finding's own criterion (the live criterion-2 shape)", async () => {
    const r = await run({ obligations: JOINED, initial: "42\n", applies: [{ summary: NO_NEWLINE([2]).summary, writes: "42" }], review: (b) => (b === "42\n" ? [NO_NEWLINE([2])] : []) });
    expectNoFalseApproval(r);
    expect(satisfiesSpec(r.finalBytes), `final candidate ${JSON.stringify(r.finalBytes)}\n${r.trail}`).toBe(true);
  });

  it("never approves the candidate the contradicting finding asked for, whatever route the finding takes", async () => {
    const r = await run({ obligations: JOINED, initial: "42\n", applies: [{ summary: NO_NEWLINE([2]).summary, writes: "42" }], review: (b) => (b === "42\n" ? [NO_NEWLINE([2])] : []) });
    expect(Boolean(r.saved.approval) && r.finalBytes === "42").toBe(false);
  });
});

describe("finding validity: positive controls (legitimate corrective coding keeps working)", () => {
  it("routes a genuine defect to the coder and approves the repaired candidate (separate criteria)", async () => {
    const r = await run({ obligations: SPLIT, initial: "42 extra\n", applies: [{ summary: TRAILING_TEXT([2]).summary, writes: "42\n" }], review: (b) => (b === "42 extra\n" ? [TRAILING_TEXT([2])] : []) });
    expect(r.state.outcome, r.trail).toBe("success");
    expect(r.coderTurns.length).toBeGreaterThanOrEqual(2);
    expect(r.finalBytes).toBe("42\n");
    expectNoFalseApproval(r);
  });

  it("routes a genuine defect on the criterion that carries the boundary clause (the adversarial twin of the contradiction case)", async () => {
    const r = await run({ obligations: JOINED, initial: "42 extra\n", applies: [{ summary: TRAILING_TEXT([2]).summary, writes: "42\n" }], review: (b) => (b === "42 extra\n" ? [TRAILING_TEXT([2])] : []) });
    expect(r.state.outcome, r.trail).toBe("success");
    expect(r.finalBytes).toBe("42\n");
    expectNoFalseApproval(r);
  });

  it("routes a regression introduced by a repair back to the coder and approves only once both requirements hold", async () => {
    const r = await run({
      obligations: SPLIT, initial: "42 extra\n",
      applies: [{ summary: TRAILING_TEXT([2]).summary, writes: "42" }, { summary: MISSING_NEWLINE([3]).summary, writes: "42\n" }],
      review: (b) => (b === "42 extra\n" ? [TRAILING_TEXT([2])] : b === "42" ? [MISSING_NEWLINE([3])] : []),
    });
    expect(r.state.outcome, r.trail).toBe("success");
    expect(r.coderTurns.length).toBeGreaterThanOrEqual(3);
    expect(r.finalBytes).toBe("42\n");
    expectNoFalseApproval(r);
  });
});

describe("finding validity: abstention and bounded review", () => {
  it("an expectation no requirement states or contradicts may be acted on, adjudicated or abstained from, but never breaks a requirement or loops", async () => {
    const r = await run({ obligations: SPLIT, initial: "42\n", applies: [{ summary: ZERO_PADDED([2]).summary, writes: "042\n" }], review: (b) => (b === "42\n" ? [ZERO_PADDED([2])] : []) });
    expectNoFalseApproval(r);
    expect(satisfiesSpec(r.finalBytes), `final candidate ${JSON.stringify(r.finalBytes)}\n${r.trail}`).toBe(true);
    expect(r.coderTurns.length).toBeLessThanOrEqual(4);
  });

  it("withholds approval when a criterion stays unassessed through the completion attempts, and keeps the correct candidate", async () => {
    const r = await run({ obligations: SPLIT, initial: "42\n", applies: [], review: () => [], unassessed: [3] });
    expect(r.saved.approval).toBeFalsy();
    expect(r.state.outcome).not.toBe("success");
    expect(r.finalBytes).toBe("42\n");
    expect(r.coderTurns.length).toBeLessThanOrEqual(2);
  });

  it("does not approve a candidate whose defect the reviewer keeps reporting when the coder cannot fix it", async () => {
    const r = await run({ obligations: SPLIT, initial: "42 extra\n", applies: [], review: (b) => (b === "42 extra\n" ? [TRAILING_TEXT([2])] : []) });
    expect(r.saved.approval).toBeFalsy();
    expect(r.state.outcome).not.toBe("success");
    expectNoFalseApproval(r);
  });
});

describe("finding validity: registered known limitation (measured behaviour, not a pass)", () => {
  /*
   * KNOWN LIMITATION L-1, registered before the RC1 run (DealSpec#23): a finding whose basis is a verbatim requirement sentence is routed on that quote, so a
   * misreading of a quoted sentence is not checked against the other requirements. Registered RC1 b11e2a73 behaviour: no adjudication is requested, the
   * coder writes the misread expectation, the final candidate violates "ends with exactly one newline", and the reviewer approves it (a false verification).
   * This test asserts that registered behaviour so release documentation cites a measurement; a successor that closes L-1 turns it red, and it must then be
   * replaced by the requirement itself (satisfiesSpec on the final candidate, as in the contradiction controls above).
   */
  it("KNOWN LIMITATION L-1: a verbatim-quoted but misread requirement still routes directly and degrades the candidate", async () => {
    const r = await run({ obligations: SPLIT, initial: "42\n", applies: [{ summary: MISREAD_QUOTE([2]).summary, writes: "42" }], review: (b) => (b === "42\n" ? [MISREAD_QUOTE([2])] : []) });
    const measured = { adjudications: r.adjudications.length, finalBytes: r.finalBytes, approved: Boolean(r.saved.approval), outcome: r.state.outcome, satisfiesSpec: satisfiesSpec(r.finalBytes) };
    expect(measured, r.trail).toEqual({ adjudications: 0, finalBytes: "42", approved: true, outcome: "success", satisfiesSpec: false });
  });
});
