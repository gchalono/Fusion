/**
 * FNXC:AutonomousRunEvidence 2026-12-24-01:37:
 * Acceptance finding 3 and addendum (DealSpec#23 comments 8016220330, 8016262232): live run 51481197233 ended review_escalated, and the reviewer probes (P1-P5) behind that decision were persisted nowhere, so the cause stayed inferred.
 * These are real pipeline runs with scripted planner, coder and reviewer sessions (no model, no network). An independent evaluator reads only the persisted state.json and must be able to resolve every probe id a reviewer cited to a controller-recorded probe (command, exit code, timed-out flag, workspace binding) on the exact candidate the reviewer was shown.
 * Covered outcomes: approval, review_escalated, a reviewer that fails mid-review, and a cancellation mid-review (the interrupt checkpoint itself must carry the probes).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent, type RoleAgentFactory } from "../agents.js";
import { runAutonomousTask, REVIEW_PROBE_COMMAND_CAP, type AutonomousRunOptions, type ReviewProbeLogEntry, type RunState } from "../pipeline.js";
import { criterionEvidenceCategories, criterionProbeEvidenceProblem, resolveProbeCitations } from "../probes.js";
import { assessmentEvidenceGap } from "../review-assessment.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const CRITERIA = 2 + STANDARD_CRITERIA.length;
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const PLAN = json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: null, installCommand: null, notes: "" });
/**
 * The behavioral criterion cites both behavior probes; the other criteria give prose evidence.
 * Probe relevance per criterion category is review-lane policy (criterionProbeEvidenceProblem) and not under test here: citing a behavior probe for a maintainability criterion is classified as incomplete.
 */
const cited = (met: boolean) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met, evidence: i === 0 ? "P1 exited 0 and P2 printed 84: value.txt holds exactly 42" : "checked" }));
const APPROVE = json({ verdict: "approve", summary: "Correct.", criteria: cited(true), issues: [], findings: [] });
/** The same approval with criterion 1 resting only on the timed-out probe P3, which the evidence rule cannot accept. */
const TIMED_OUT_CITATION = json({ verdict: "approve", summary: "Correct.", criteria: cited(true).map((c, i) => (i === 0 ? { ...c, evidence: "P3 printed the stored value" } : c)), issues: [], findings: [] });
const JUDGMENT = json({
  verdict: "revise", summary: "Needs an operator decision.", criteria: cited(true).map((c, i) => (i === 0 ? { ...c, met: false } : c)), issues: [],
  findings: [{ id: "F1", severity: "major", kind: "judgment", criteria: [1], file: "value.txt", line: 1, summary: "Plain-text storage conflicts with policy.", evidence: "P1 shows the value is stored in plain text.", escalate: true }],
});

interface ScriptedProbe { command: string; exitCode: number | null; timedOut?: boolean }
const PROBES: ScriptedProbe[] = [
  { command: "grep -qx 42 value.txt", exitCode: 0 },
  { command: "python3 app.py 2", exitCode: 0 },
  { command: `printf '%s' ${"x".repeat(REVIEW_PROBE_COMMAND_CAP + 50)}`, exitCode: null, timedOut: true },
];

/** Each reviewer session runs PROBES (recorded with the controller's evidence binding), then answers with `answer`. */
function factory(answer: () => Promise<string>, probes: ScriptedProbe[] = PROBES): RoleAgentFactory {
  return async (options) => {
    const executed: Array<{ id: string; command: string; exitCode: number | null; timedOut: boolean; workspace?: { kind: "candidate"; root: string; tree: string } }> = [];
    const agent = {
      role: options.role,
      prompt: async () => {
        if (options.role === "planner") return { text: PLAN, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (!executed.length) {
          const binding = options.reviewerEvidence;
          probes.forEach((p, i) => executed.push({
            id: `P${i + 1}`, command: p.command, exitCode: p.exitCode, timedOut: p.timedOut === true,
            ...(binding ? { workspace: { kind: "candidate" as const, root: binding.candidateRoot, tree: binding.candidateTree } } : {}),
          }));
        }
        return { text: await answer(), stopReason: "stop", toolCalls: executed.length, continuations: 0 };
      },
      executedCommands: () => executed.map((e) => ({ ...e })),
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent;
    return agent;
  };
}

const newFixture = () => valueFixture({ criteria: ["value.txt contains exactly 42"] });

async function run(agentFactory: RoleAgentFactory, extra: Partial<AutonomousRunOptions> = {}, fx = newFixture()) {
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-probe-evidence-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, reviewMode: "probe", agentFactory, ...extra,
  });
  return result.state as RunState;
}

/** What an independent evaluator sees: the persisted state.json, not the in-memory result. */
const persisted = (state: RunState): RunState => JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8"));

/**
 * The evaluator's reconstruction: every probe id cited by a recorded round resolves, in that round's probe log entry, to a probe bound to the exact candidate the reviewer was shown.
 * Returns the resolved probes per round so callers can assert on them.
 */
function reconstruct(state: RunState) {
  return state.reviews.map((round) => {
    // Cited ids resolve within the reviewer session named by the round's final decision (ids restart at P1 in every session).
    const session = state.reviewDecisions?.find((d) => d.round === round.round && d.pass === "final")?.session;
    expect(session, `round ${round.round} has no final decision naming its reviewer session`).toBeDefined();
    const entry = state.reviewProbes?.find((e) => e.session === session);
    expect(entry, `round ${round.round} has no probe log entry`).toBeDefined();
    expect(entry!.round).toBe(round.round);
    expect(entry!.status).toBe("completed");
    expect(entry!.candidateFingerprint).toMatch(/^fp2:sha256:[0-9a-f]{64}$/);
    const texts = [...(round.criteria ?? []).map((c) => c.evidence), ...(round.findings ?? []).map((f) => f.evidence ?? "")];
    const citedIds = [...new Set(texts.flatMap((t) => t.match(/\bP\d+\b/g) ?? []))];
    expect(citedIds.length).toBeGreaterThan(0);
    const resolved = citedIds.map((id) => {
      const probe = entry!.probes.find((p) => p.id === id);
      expect(probe, `round ${round.round} cites ${id}, which is not recorded`).toBeDefined();
      expect(probe!.workspace).toEqual({ kind: "candidate", tree: entry!.candidateFingerprint });
      return probe!;
    });
    return { round: round.round, entry: entry!, resolved };
  });
}

const expectRecordedProbes = (entry: ReviewProbeLogEntry) => {
  expect(entry.probes.map((p) => [p.id, p.exitCode, p.timedOut])).toEqual([["P1", 0, false], ["P2", 0, false], ["P3", null, true]]);
  expect(entry.probes.map((p) => p.command.slice(0, 22))).toEqual(["grep -qx 42 value.txt", "python3 app.py 2", "printf '%s' xxxxxxxxxx"]);
  expect(entry.probes[2]!.command).toHaveLength(REVIEW_PROBE_COMMAND_CAP);
  // The probe copy's temporary root is not persisted.
  expect(JSON.stringify(entry)).not.toContain('"root"');
};

describe("reviewer probe evidence survives every review outcome", () => {
  it("lets an evaluator resolve every cited probe of an approving round to the exact approved candidate", async () => {
    const state = persisted(await run(factory(async () => APPROVE)));
    expect(state.outcome, state.failureReason).toBe("success");
    const [round] = reconstruct(state);
    expect(round!.resolved.map((p) => p.command)).toEqual(["grep -qx 42 value.txt", "python3 app.py 2"]);
    expect(round!.resolved.every((p) => p.exitCode === 0 && !p.timedOut)).toBe(true);
    // The probes ran on exactly the candidate that was approved.
    expect(round!.entry.candidateFingerprint).toBe(state.approval!.diffSha256);
    expectRecordedProbes(round!.entry);
  });

  /*
  FNXC:AutonomousRunEvidence 2026-12-24-01:53:
  Acceptance criterion A6: the controller's per-criterion decision and reason are persisted for the initial assessment and each targeted completion, so an evaluator can check them against the recorded probes and the plan's criterion texts.

  FNXC:AutonomousRunEvidence 2026-12-24-02:04:
  Acceptance reply 8016894041: every pass lists every criterion with its cited probe ids and rule categories, and a "final" entry ties the round's disposition to the same round and fingerprint.
  */
  it("persists the controller's per-criterion decisions and reasons, which an evaluator can verify from state.json alone", async () => {
    let turn = 0;
    const state = persisted(await run(factory(async () => (turn++ === 0 ? TIMED_OUT_CITATION : APPROVE))));
    expect(state.outcome, state.failureReason).toBe("success");
    const decisions = state.reviewDecisions!;
    expect(decisions.map((d) => [d.round, d.pass])).toEqual([[1, "initial"], [1, "completion-1"], [1, "final"]]);
    const [initial, completion, final] = decisions;
    for (const entry of decisions) expect(entry.candidateFingerprint).toBe(state.approval!.diffSha256);
    // Every pass lists every criterion with the categories the rule applied to it.
    const texts = state.plan!.acceptanceCriteria;
    for (const entry of decisions) {
      expect(entry.criteria.map((c) => c.criterion)).toEqual(texts.map((_, i) => i + 1));
      expect(entry.criteria.map((c) => c.categories)).toEqual(texts.map((t) => criterionEvidenceCategories(t)));
    }
    // Initial pass: criterion 1 is a gap, every other criterion is supported.
    expect(initial!.criteria.filter((c) => c.decision !== "supported").map((c) => c.criterion)).toEqual([1]);
    const gap = initial!.criteria[0]!;
    expect(gap).toMatchObject({ criterion: 1, met: true, decision: "gap", evidence: ["P3"] });
    // The evaluator re-applies the published rule to the persisted inputs and gets the reason the engine recorded.
    const probes = state.reviewProbes!.find((e) => e.round === 1)!.probes;
    const criterionText = state.plan!.acceptanceCriteria[0]!;
    expect(gap.reason).toBe(assessmentEvidenceGap(criterionText, { id: 1, met: true, evidence: "P3 printed the stored value" }, probes, initial!.candidateFingerprint!));
    expect(gap.reason).toMatch(/\S/);
    // Completion pass: the criterion sent back is marked asked and now supported on probes that resolve to successful candidate probes.
    expect(completion!.criteria.filter((c) => c.asked).map((c) => c.criterion)).toEqual([1]);
    expect(completion!.criteria[0]).toMatchObject({ criterion: 1, met: true, decision: "supported", evidence: ["P1", "P2"], asked: true });
    expect(completion!.criteria.slice(1).every((c) => c.decision === "supported" && !c.asked)).toBe(true);
    for (const id of completion!.criteria[0]!.evidence) {
      expect(probes.find((p) => p.id === id)).toMatchObject({ exitCode: 0, timedOut: false, workspace: { kind: "candidate", tree: completion!.candidateFingerprint } });
    }
    // The final entry ties the round's disposition to the same round and candidate.
    expect(final).toMatchObject({ round: 1, pass: "final", outcome: "approve" });
    expect(final!.criteria.every((c) => c.met === true)).toBe(true);
  });

  it("keeps the probes behind a review_escalated round, with nothing approved", async () => {
    const state = persisted(await run(factory(async () => JUDGMENT)));
    expect(state.outcome, state.failureReason).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    const [round] = reconstruct(state);
    expect(round!.resolved.map((p) => p.id)).toEqual(["P1", "P2"]);
    expectRecordedProbes(round!.entry);
    // The escalated disposition and the unmet criterion are recorded for the round, even with nothing missing in the assessment.
    const passes = state.reviewDecisions!.map((d) => d.pass);
    expect([passes[0], passes.at(-1)]).toEqual(["initial", "final"]);
    expect(state.reviewDecisions!.at(-1)).toMatchObject({ round: 1, outcome: "review_escalated", candidateFingerprint: round!.entry.candidateFingerprint });
    expect(state.reviewDecisions!.at(-1)!.criteria[0]).toMatchObject({ criterion: 1, met: false });
  });

  it("keeps the probes of a reviewer that fails mid-review, marked failed", async () => {
    const state = persisted(await run(factory(async () => { throw new Error("reviewer session crashed after probing"); })));
    expect(state.outcome).not.toBe("success");
    expect(state.reviews).toEqual([]);
    expect(state.approval).toBeUndefined();
    const entry = state.reviewProbes?.at(-1);
    expect(entry).toMatchObject({ round: 1, status: "failed" });
    expect(entry!.candidateFingerprint).toMatch(/^fp2:sha256:[0-9a-f]{64}$/);
    expectRecordedProbes(entry!);
  });

  it("writes the probes into the interrupt checkpoint itself when the run is cancelled mid-review", async () => {
    const controller = new AbortController();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-probe-evidence-cancel-"));
    let atCheckpoint: RunState | undefined;
    let checkpointed!: () => void;
    const checkpointWritten = new Promise<void>((resolve) => { checkpointed = resolve; });
    const final = await run(factory(async () => {
      // Cancel while the reviewer session is still open, after it has run its probes; the session ends only after the checkpoint is on disk.
      controller.abort("SIGTERM");
      await checkpointWritten;
      throw new Error("reviewer session aborted");
    }), {
      runsRoot,
      cancellation: {
        signal: controller.signal,
        onCheckpoint: () => {
          const dir = readdirSync(runsRoot).map((d) => join(runsRoot, d)).find((d) => existsSync(join(d, "state.json")));
          atCheckpoint = dir ? JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) : undefined;
          checkpointed();
        },
      },
    }).catch(() => undefined);
    expect(atCheckpoint, "the interrupt checkpoint wrote no state.json").toBeDefined();
    const entry = atCheckpoint!.reviewProbes?.at(-1);
    expect(entry).toMatchObject({ round: 1, status: "interrupted" });
    expect(entry!.candidateFingerprint).toMatch(/^fp2:sha256:[0-9a-f]{64}$/);
    expectRecordedProbes(entry!);
    expect(atCheckpoint!.approval).toBeUndefined();
    // The run's final state keeps the same interrupted record.
    if (final) expect(persisted(final).reviewProbes?.at(-1)).toMatchObject({ round: 1, status: "interrupted" });
  });

  /*
  FNXC:AutonomousRunEvidence 2026-12-24-09:16:
  A review interrupted and resumed on the same candidate runs two reviewer sessions for one round, and both number their probes from P1.
  Each decision names its session, so an evaluator resolves "P1" to the probe the deciding session ran, never to the interrupted session's probe of the same id.
  */
  it("binds every decision to the reviewer session that produced it when an interrupted review is resumed on the same candidate", async () => {
    const fx = newFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-probe-evidence-resume-"));
    const runId = "probe-evidence-resume";
    const controller = new AbortController();
    let checkpointed!: () => void;
    const checkpointWritten = new Promise<void>((resolve) => { checkpointed = resolve; });
    // The interrupted session's P1 failed: a different probe under the same id as the resumed session's passing P1.
    const interruptedProbes: ScriptedProbe[] = [{ command: "grep -qx 41 value.txt", exitCode: 1 }];
    await run(factory(async () => {
      controller.abort("SIGTERM");
      await checkpointWritten;
      throw new Error("reviewer session aborted");
    }, interruptedProbes), { runsRoot, runId, cancellation: { signal: controller.signal, onCheckpoint: () => checkpointed() } }, fx).catch(() => undefined);

    const state = persisted(await run(factory(async () => APPROVE), { runsRoot, runId }, fx));
    expect(state.outcome, state.failureReason).toBe("success");
    const fp = state.approval!.diffSha256;
    expect(state.reviewProbes!.map((e) => [e.session, e.round, e.status, e.candidateFingerprint])).toEqual([[1, 1, "interrupted", fp], [2, 1, "completed", fp]]);
    expect(state.reviewProbes![0]!.probes.map((p) => [p.id, p.exitCode])).toEqual([["P1", 1]]);
    // Every decision of the approving round names the resumed session.
    expect(state.reviewDecisions!.length).toBeGreaterThan(0);
    expect(new Set(state.reviewDecisions!.map((d) => d.session))).toEqual(new Set([2]));
    const [round] = reconstruct(state);
    expect(round!.entry.session).toBe(2);
    expect(round!.resolved.find((p) => p.id === "P1")).toMatchObject({ command: "grep -qx 42 value.txt", exitCode: 0 });
  });
});

/*
FNXC:AutonomousRunEvidence 2026-12-24-10:20:
N3 from live run 51557681503 (DealSpec#23 comment 8028960879): the reviewer cited its own sub-probe labels (`# P9` inside controller probe P4).
A label citation resolves to the command that declared it; an id that is also another command's label is ambiguous and supports a met judgement only when every candidate qualifies.
*/
describe("reviewer-declared sub-probe labels (N3)", () => {
  const tree = "fp2:sha256:" + "a".repeat(64);
  const at = (id: string, command: string, exitCode: number | null) => ({ id, command, exitCode, timedOut: false, workspace: { kind: "candidate" as const, tree } });
  const script = at("P1", "python3 - <<'EOF'\n# P8 empty file\nimport app\n# P9 header only\nprint(app.summarize([], ['name']))\nEOF", 0);
  const failing = at("P2", "python3 -m unittest -v", 1);

  it("resolves a cited label that is not a controller id to the command that declared it, and only to it", () => {
    expect(resolveProbeCitations("P9 printed counts of 0", [script, failing])).toEqual([{ cited: "P9", probes: [script] }]);
    expect(resolveProbeCitations("P7 printed counts of 0", [script, failing])).toEqual([{ cited: "P7", probes: [] }]);
    const wrapped = at("P3", "bash -lc '# P11 empty column\npython3 app.py'", 0);
    expect(resolveProbeCitations("P11 shows it", [script, wrapped]).map((c) => c.probes.map((p) => p.id))).toEqual([["P3"]]);
    // A label merely mentioned (grep pattern, trailing comment) is not a declaration.
    expect(resolveProbeCitations("P9", [at("P4", "grep -c P9 notes.txt; echo done # see P9", 0)])).toEqual([{ cited: "P9", probes: [] }]);
    expect(criterionProbeEvidenceProblem("a header-only file prints counts of 0", "P9 printed counts of 0", [script, failing], tree, true)).toBeUndefined();
    // Before N3 this citation was "not recorded" and the met criterion became a gap.
    expect(criterionProbeEvidenceProblem("a header-only file prints counts of 0", "P7 printed counts of 0", [script, failing], tree, true)).toBe("the cited probe was not recorded by this reviewer");
  });

  it("never lets an ambiguous label borrow another command's success for a met judgement", () => {
    // P2 is the failing controller probe, and the successful script also declares a "P2" label: the citation names both.
    const labelled = at("P1", "echo 'P2: header only' && python3 app.py --header-only", 0);
    expect(resolveProbeCitations("P2 shows it", [labelled, failing]).map((c) => c.probes.map((p) => p.id))).toEqual([["P2", "P1"]]);
    expect(criterionProbeEvidenceProblem("a header-only file prints counts of 0", "P2 shows it", [labelled, failing], tree, true)).toMatch(/does not assess/);
    // An unmet judgement may rest on either candidate.
    expect(criterionProbeEvidenceProblem("a header-only file prints counts of 0", "P2 shows it fails", [labelled, failing], tree, false)).toBeUndefined();
  });

  it("approves on a cited sub-probe label and persists how the citation was resolved", async () => {
    const LABELLED: ScriptedProbe[] = [{ command: "sh -c 'set -e\n# P7 stored value\ngrep -qx 42 value.txt && python3 app.py 2'", exitCode: 0 }];
    const answer = json({ verdict: "approve", summary: "Correct.", criteria: cited(true).map((c, i) => (i === 0 ? { ...c, evidence: "P7 exited 0: value.txt holds exactly 42" } : c)), issues: [], findings: [] });
    const state = persisted(await run(factory(async () => answer, LABELLED)));
    expect(state.outcome, state.failureReason).toBe("success");
    const initial = state.reviewDecisions!.find((d) => d.round === 1 && d.pass === "initial")!;
    expect(initial.criteria[0]).toMatchObject({ criterion: 1, decision: "supported", evidence: ["P7"], resolved: [{ cited: "P7", probes: ["P1"] }] });
    // The resolved id is a recorded probe of the approved candidate.
    const entry = state.reviewProbes!.find((e) => e.session === initial.session)!;
    expect(entry.probes.find((p) => p.id === "P1")).toMatchObject({ exitCode: 0, workspace: { kind: "candidate", tree: state.approval!.diffSha256 } });
  });
});

