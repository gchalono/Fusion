/**
 * FNXC:AutonomousRunStagnation 2026-12-21-09:33:
 * Real pipeline runs with scripted sessions: a repair or review loop that stops making progress ends as "stalled" with a diagnostic instead of using every remaining repair and review round.

 *
 * FNXC:AutonomousRunStagnation 2026-12-22-00:26:
 * Runs use the shared value-CLI fixture with an operator source scope; without it every run stopped in `preparing` and no stagnation path was reached.
 * Scripts end on values the operator behavior accepts (42), and every scripted finding reproduces against a repository file, so a re-check turn cannot shift the scripted reviews onto later rounds.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { renderReport } from "../report.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";
import { upholdSpecCheck } from "./fixtures/spec-check.js";

/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
Scripted verdicts assess every plan criterion: the operator check the controller fixes at the front, the planner's one obligation, then the standard criteria (pipeline.ts since 0f42b1b0).
The former 1 + standard count left the last criterion unassessed, so every scripted approval was malformed and escalated (baseline failures in hosted runs 51417769358 and 51444374564).
*/
const CRITERIA = 2 + STANDARD_CRITERIA.length;

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const plan = (verifyCommand: string | null, criteria = ["value.txt contains exactly 42"]) => json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: criteria, verifyCommand, installCommand: null, differential: null });
const allMet = (unmet: number[] = []) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const finding = (over: Record<string, unknown> = {}) => ({
  id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt does not contain 42",
  expected: "42", actual: "something else", reproduction: "grep -qx 42 value.txt", acceptance: "value.txt contains exactly 42", ...over,
});
const verdict = (v: "approve" | "revise", findings: unknown[] | undefined, unmet: number[] = v === "revise" ? [1] : [], issues: string[] = []) =>
  json({ verdict: v, summary: v === "approve" ? "Correct." : "Wrong value.", criteria: allMet(unmet), issues, ...(findings ? { findings } : {}) });

/*
FNXC:AutonomousRunVerification 2026-12-23-23:04:
Since 6260b136 (classifyVerification in probes.ts) a planner-selected verifier that is not a recognizable test runner (here a grep of value.txt) never counts as a pass; only an operator-authorized custom verifier does (classifyVerification, pinned in probes.test.ts).
These fixtures always meant their check as the operator's acceptance command, so they pass it as the operator's verifyCommand; without it verification could never pass, repairs looped into "stalled", and delivery never created the run branch (51439534319, 51444374564).
*/
/** Coder writes `values[i]` on its i-th turn; the reviewer answers with `reviews[j]` on its j-th prompt (re-checks included). */
async function run(script: { values: string[]; reviews: string[]; verify?: string; criteria?: string[]; coderTexts?: string[] }) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const workspaceDuringCoding: string[] = [];
  const events: string[] = [];
  const fx = valueFixture({ criteria: script.criteria ?? ["value.txt contains exactly 42"], bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-stagnation-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    ...(script.verify ? { verifyCommand: script.verify } : {}),
    agentFactory: async (options) => {
      const agent = {
        role: options.role,
        prompt: async (text: string) => {
          const specCheck = upholdSpecCheck(text);
          if (specCheck) return { text: specCheck, stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "planner") return { text: plan(script.verify ?? null, script.criteria), stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "coder") {
            const turn = coderPrompts.push(text) - 1;
            workspaceDuringCoding.push(readFileSync(join(options.cwd, "value.txt"), "utf8"));
            writeFileSync(join(options.cwd, "value.txt"), `${script.values[Math.min(turn, script.values.length - 1)]}\n`);
            return { text: script.coderTexts?.[turn] ?? "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          const turn = reviewerPrompts.push(text) - 1;
          return { text: script.reviews[turn] ?? verdict("approve", []), stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
      return agent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, workspaceDuringCoding, events };
}

const VERIFY = "grep -qx 42 value.txt";

describe("repair-loop stagnation", () => {
  it("stops when a repair leaves the patch unchanged", async () => {
    const { state, coderPrompts, events } = await run({ verify: VERIFY, values: ["40", "41", "41"], reviews: [] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "unchanged_patch", phase: "repair" });
    expect(coderPrompts).toHaveLength(3);
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(events.some((e) => e.startsWith("stalled:"))).toBe(true);
    expect(renderReport(state)).toContain("unchanged_patch");
    // The stalled candidate is preserved for the operator rather than discarded.
    expect(readFileSync(join(state.runDir, "candidate.patch"), "utf8")).toContain("+41");
  });

  it("stops when the same failure repeats across different repairs", async () => {
    const { state, coderPrompts } = await run({ verify: VERIFY, values: ["40", "41", "43"], reviews: [] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "repeated_test_failure" });
    expect(coderPrompts).toHaveLength(3);
  });

  it("stops when a repair restores an earlier patch", async () => {
    const { state } = await run({ verify: "test \"$(cat value.txt)\" = 42 || { cat value.txt; exit 1; }", values: ["40", "41", "40"], reviews: [] });
    expect(state.stagnation).toMatchObject({ kind: "oscillating_patch" });
  });

  it("lets a repair loop that makes progress finish", async () => {
    const { state, coderPrompts } = await run({ verify: VERIFY, values: ["40", "42"], reviews: [verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(2);
    expect(state.stagnation).toBeUndefined();
  });
});

describe("repair-loop stagnation with a measured objective (Codex acceptance)", () => {
  // Prints the measurement with the run's own timing noise, and fails until the latency reaches the 100 ms target.
  const LATENCY = "v=$(head -n1 value.txt); echo \"expected latency 100 ms, actual latency $v ms\"; echo \"Duration $(date +%N) ms at $(date -u +%Y-%m-%dT%H:%M:%SZ)\"; test \"$v\" -le 100";

  it("lets repairs that keep improving the measured value continue to success", async () => {
    const { state, coderPrompts } = await run({ verify: LATENCY, values: ["500", "200", "150", "42"], reviews: [verdict("approve", [])] });
    expect(state.stagnation).toBeUndefined();
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(4);
  });

  it("stops when the measured value gets worse across repairs", async () => {
    const { state, coderPrompts } = await run({ verify: LATENCY, values: ["150", "200", "500"], reviews: [] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "no_progress", phase: "repair" });
    expect(coderPrompts).toHaveLength(3);
  });

  it("still stops on the identical measured failure despite timing noise", async () => {
    // Different patches (the second line changes), the same measured value, different timestamps and durations in the output.
    const { state } = await run({ verify: LATENCY, values: ["500", "500\nb", "500\nc"], reviews: [] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "repeated_test_failure" });
  });
});

describe("review-loop stagnation", () => {
  it("tries the redesign round before declaring a review stall, then stops when the redesign does not change the patch", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "40", "40"], reviews: [verdict("revise", [finding()]), verdict("revise", [finding()]), verdict("revise", [finding()])] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "unchanged_patch", phase: "review" });
    expect(state.redesignRounds).toBe(1);
    expect(coderPrompts).toHaveLength(3);
    expect(reviewerPrompts).toHaveLength(3);
    expect(state.pushed).toBeFalsy();
    expect(state.approval).toBeUndefined();
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-20:28:
  The live 51557681503 shape: round 2 keeps the issue count flat (2 -> 2) while a criterion round 1 judged unmet is now met and none regressed.
  That is progress: no redesign instruction and no stall escalation; at the default round limit it converges into the grace round, and the next revision delivers.
  */
  it("does not redesign a review that keeps its issue count while making criteria met: it converges and finishes", async () => {
    const notForty = finding({ id: "G1", criteria: [3], summary: "value.txt still holds the placeholder 40", expected: "not 40", actual: "40", reproduction: "grep -qv 40 value.txt", acceptance: "value.txt no longer holds 40" });
    const another = finding({ id: "F2", summary: "value.txt is not 42", reproduction: "test \"$(cat value.txt)\" = 42" });
    const { state, events } = await run({ values: ["40", "41", "42"], reviews: [verdict("revise", [finding(), notForty], [1, 3]), verdict("revise", [finding(), another], [1]), verdict("approve", [])] });
    expect(state.reviews.slice(0, 2).map((r) => r.issues.length)).toEqual([2, 2]);
    expect(state.redesignRounds ?? 0).toBe(0);
    expect(events.some((e) => e.startsWith("review-redesign:"))).toBe(false);
    expect(events.some((e) => e.startsWith("review-grace:") && e.includes("more criteria met"))).toBe(true);
    expect(state.outcome).toBe("success");
  });

  it("negative control: a flat count that swaps one unmet criterion for another is still a stall and gets the redesign round", async () => {
    const notForty = finding({ id: "G1", criteria: [3], summary: "value.txt still holds the placeholder 40", expected: "not 40", actual: "40", reproduction: "grep -qv 40 value.txt", acceptance: "value.txt no longer holds 40" });
    const notFortyOne = finding({ id: "H1", criteria: [4], summary: "value.txt now holds 41", expected: "not 41", actual: "41", reproduction: "grep -qv 41 value.txt", acceptance: "value.txt does not hold 41" });
    const { state, events } = await run({ values: ["40", "41", "42"], reviews: [verdict("revise", [finding(), notForty], [1, 3]), verdict("revise", [finding(), notFortyOne], [1, 4]), verdict("approve", [])] });
    expect(state.reviews.slice(0, 2).map((r) => r.issues.length)).toEqual([2, 2]);
    expect(state.redesignRounds).toBe(1);
    expect(events.some((e) => e.startsWith("review-redesign:"))).toBe(true);
  });

  it("stops when the same confirmed finding survives two revisions", async () => {
    const { state, reviewerPrompts } = await run({ values: ["40", "41", "43"], reviews: [verdict("revise", [finding()]), verdict("revise", [finding()]), verdict("revise", [finding()])] });
    expect(state.outcome).toBe("stalled");
    expect(state.stagnation).toMatchObject({ kind: "repeated_findings" });
    expect(reviewerPrompts).toHaveLength(3);
  });

  it("lets the coder answer a refuted conflict claim even when it left the patch unchanged while claiming", async () => {
    const criteria = ["value.txt contains exactly 42", "value.txt stays 1"];
    const claim = json({ conflict: { conflictingCriteria: [1, 2], description: "42 and 1 cannot both hold", evidence: ["cat value.txt"], alternatives: [{ id: "A", description: "write 42", satisfies: [1], violates: [2] }, { id: "B", description: "keep 1", satisfies: [2], violates: [1] }], recommendation: { alternative: "A", rationale: "task" }, implemented: "A" } }) + "\nSTATUS: CONFLICT: 42 vs 1";
    // FNXC:AutonomousRunReview 2026-12-23-23:48: the plan matrix is the two operator checks, the planner's two matching obligations, then the standard criteria; the wrong value leaves operator check 1 and its restating obligation 3 unmet.
    const all = (unmet: number[]) => Array.from({ length: 2 * criteria.length + STANDARD_CRITERIA.length }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
    // Round 1 has two grounds and round 2 one, so no redesign is due: only the claim rule keeps round 2 from being a stall.
    /*
    FNXC:AutonomousRunReview 2026-12-24-02:50:
    Since successor D2 the controller re-runs earlier confirmed reproductions on every later candidate, and an approval they contradict is not accepted.
    F2 used to be a defect nothing ever fixed (app.py usage) that the reviewer silently dropped before approving; it now describes the same wrong value through another observable (the file's first line), so the 42 fix resolves it and the test keeps its subject, the refuted conflict claim.
    */
    const revise = json({ verdict: "revise", summary: "Wrong value.", criteria: all([1, 3]), issues: [], findings: [finding({ criteria: [1, 3] }), finding({ id: "F2", criteria: [1, 3], summary: "the first line of value.txt is not 42", expected: "42", actual: "40", reproduction: "test \"$(head -n 1 value.txt)\" = 42", acceptance: "value.txt starts with 42" })] });
    const refuted = json({ verdict: "revise", summary: "Wrong value.", criteria: all([1, 3]), issues: [], findings: [finding({ criteria: [1, 3] })], conflictGenuine: false, conflictAssessment: "Criterion 2 is about the original file; both hold." });
    const approve = json({ verdict: "approve", summary: "Correct.", criteria: all([]), issues: [], findings: [] });
    const { state, coderPrompts } = await run({ values: ["40", "40", "42"], criteria, coderTexts: ["Done.\nSTATUS: DONE", claim], reviews: [revise, refuted, approve] });
    expect(coderPrompts).toHaveLength(3);
    expect(coderPrompts[2]).toContain("both hold");
    expect(state.outcome).toBe("success");
  });
});
