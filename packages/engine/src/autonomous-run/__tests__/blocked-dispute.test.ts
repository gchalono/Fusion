/**
 * FNXC:AutonomousRunReview 2026-12-24-10:01:
 * N2 (DealSpec#23 comment 8028960879, live run 51557681503 on 7be8f13f): after a reviewer finding that contradicted the task, the coder answered the revision with `STATUS: BLOCKED` and a correct objection, and the run ended `blocked` (not resumable) with no adjudication of the disputed finding.
 * Real pipeline runs with scripted sessions pin the invariants: a BLOCKED that disputes a reviewer finding during a revision reaches an independent adjudication before the run ends, a BLOCKED on a turn that answers no finding stays terminal, and repeated disputes stay bounded.
 * Failing-first reproduction only; the fix's shape (who adjudicates and how) is coordinated with the review lane on the ledger.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const CRITERIA = 2 + STANDARD_CRITERIA.length;
const VERIFY = "grep -qx 42 value.txt";
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const plan = json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: VERIFY, installCommand: null, differential: null });
const criteria = (unmet: number[]) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
/** A reproducible finding whose expectation (43) contradicts the task's own criterion (42); its reproduction fails on the correct candidate, so the controller confirms it. */
const WRONG_FINDING = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt must contain 43",
  expected: "43", actual: "42", reproduction: "grep -qx 43 value.txt", acceptance: "value.txt contains exactly 43" };
const revise = json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1]), issues: [], findings: [WRONG_FINDING] });
const approve = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [] });
const OBJECTION = "reviewer finding F1 requires 43, which contradicts acceptance criterion 1 (value.txt contains exactly 42)";

async function run(script: { coderTexts: string[]; reviews: string[] }) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const events: string[] = [];
  const fx = valueFixture({ criteria: ["value.txt contains exactly 42"], bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-blocked-dispute-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: VERIFY,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: plan, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          // The coder always leaves the correct value; only its status line differs.
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          return { text: script.coderTexts[Math.min(turn, script.coderTexts.length - 1)], stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        return { text: script.reviews[turn] ?? approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent),
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, events };
}

describe("a coder BLOCKED that disputes a reviewer finding (N2)", () => {
  it("is adjudicated independently instead of ending the run blocked, and a sustained objection lets the correct candidate pass", async () => {
    const { state, reviewerPrompts } = await run({ coderTexts: ["Done.\nSTATUS: DONE", `The value is already correct.\nSTATUS: BLOCKED: ${OBJECTION}`], reviews: [revise, approve] });
    expect(state.outcome).not.toBe("blocked");
    // The objection reaches an independent reviewer turn after the BLOCKED.
    expect(reviewerPrompts.slice(1).some((p) => p.includes(OBJECTION))).toBe(true);
    expect(state.outcome).toBe("success");
  });

  it("stays bounded when the dispute is rejected and the coder blocks again", async () => {
    const { state, coderPrompts } = await run({ coderTexts: ["Done.\nSTATUS: DONE", `STATUS: BLOCKED: ${OBJECTION}`], reviews: [revise, revise, revise, revise] });
    expect(state.outcome).not.toBe("success");
    expect(coderPrompts.length).toBeLessThanOrEqual(3);
    expect(state.approval).toBeUndefined();
  });

  it("control: a BLOCKED on the initial turn, answering no finding, stays terminal and is never reviewed", async () => {
    const { state, reviewerPrompts } = await run({ coderTexts: ["STATUS: BLOCKED: the sandbox has no network"], reviews: [] });
    expect(state.outcome).toBe("blocked");
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(reviewerPrompts).toHaveLength(0);
  });
});
