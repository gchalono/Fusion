/**
 * FNXC:AutonomousRunVerification 2026-12-23-23:28:
 * Supplemental assignment (acceptance-lane finding, DealSpec#23): a planner-selected verifier that exits 0 without recognizable evidence used to be fed back to the coder as a failed verification until the repair loop stalled, with no word that the verifier itself was inadequate.
 * Real pipeline runs with scripted sessions pin the replacement: the run names the inadequate verifier, replaces it (detected command first, else one planner correction turn) without spending a coder repair, holds the replacement to the same evidence standard, and fails non-resumably after MAX_VERIFIER_REPLACEMENTS.
 * Review is skipped so these runs exercise verification alone; the verifiers read the committed value.txt, which the operator scope lets the coder change.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { MAX_VERIFIER_REPLACEMENTS, resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { renderReport } from "../report.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const plan = (verifyCommand: string) => json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand, installCommand: null, differential: null });
/** A unittest module that passes only when value.txt holds 42; its runner reports executed tests ("Ran 1 test"). */
const VALUE_TEST = "import unittest\n\nclass ValueTest(unittest.TestCase):\n    def test_value(self):\n        with open('value.txt') as f:\n            self.assertEqual(f.read().strip(), '42')\n\nif __name__ == '__main__':\n    unittest.main()\n";
/** Exits 0 when value.txt holds 42 but prints nothing the controller recognizes as test or static-analysis evidence. */
const GREP = "grep -qx 42 value.txt";

/** The planner answers the plan first, then `corrections[i]` on its i-th verifier-correction turn; the coder writes `values[i]` on its i-th turn. */
async function run(script: { extraFiles?: Record<string, string>; corrections?: string[]; values?: string[]; plan?: string }) {
  const plannerPrompts: string[] = [];
  const coderPrompts: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const fx = valueFixture({ extraFiles: script.extraFiles, bare: false });
  const values = script.values ?? ["42"];
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-verifier-adequacy-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    skipReview: true,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") {
          const turn = plannerPrompts.push(text) - 1;
          const answer = turn === 0 ? plan(script.plan ?? GREP) : json({ verifyCommand: script.corrections?.[turn - 1] ?? GREP });
          return { text: answer, stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        const turn = coderPrompts.push(text) - 1;
        writeFileSync(join(options.cwd, "value.txt"), `${values[Math.min(turn, values.length - 1)]}\n`);
        return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent),
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  return { state, plannerPrompts, coderPrompts, events, saved: JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState };
}

describe("an inadequate planner-selected verifier", () => {
  it("is named, replaced by the repository's detected test command without a coder repair, and the run passes on executed tests", async () => {
    const { state, plannerPrompts, coderPrompts, events } = await run({ extraFiles: { "test_value.py": VALUE_TEST } });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(plannerPrompts).toHaveLength(1);
    const inadequate = events.filter((e) => e.type === "verify-inadequate");
    expect(inadequate).toHaveLength(1);
    expect(inadequate[0]!.message).toContain(GREP);
    expect(inadequate[0]!.message).toContain("a successful exit alone does not establish correctness");
    expect(events.some((e) => e.type === "repair")).toBe(false);
    expect(state.verifyCommand).toBe("python3 -m unittest discover -v");
    expect(state.verifySource).toBe("detected");
    expect(state.rejectedVerifiers).toEqual([GREP]);
    expect(state.verifications[0]).toMatchObject({ command: GREP, exitCode: 0, passed: false, evidenceKind: "unsubstantiated", inadequateVerifier: true });
    expect(state.verifications.at(-1)).toMatchObject({ command: "python3 -m unittest discover -v", passed: true, evidenceKind: "tests", testCountProven: true });
    const report = renderReport(state);
    expect(report).toContain(`rejected verifiers (exited 0 without recognizable test or static-analysis evidence): \`${GREP}\``);
    expect(report).toContain("Repair iterations (failed verifications fed back to the coder): 0");
  });

  it("asks the planner for a replacement when none is detected, and verifies with it", async () => {
    const replacement = "python3 -m unittest -v check_value";
    const { state, plannerPrompts, coderPrompts } = await run({ extraFiles: { "check_value.py": VALUE_TEST }, corrections: [replacement] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(plannerPrompts).toHaveLength(2);
    expect(plannerPrompts[1]).toContain("Verification command rejected");
    expect(plannerPrompts[1]).toContain(GREP);
    expect(state.verifyCommand).toBe(replacement);
    expect(state.verifySource).toBe("planner");
    expect(state.verifications.at(-1)).toMatchObject({ command: replacement, passed: true, evidenceKind: "tests" });
  });

  it("holds every replacement to the same standard and ends, not resumable and not stalled, after the replacement bound", async () => {
    const corrections = ["grep -x 42 value.txt", "grep -Fx 42 value.txt"];
    const { state, plannerPrompts, coderPrompts, saved } = await run({ corrections });
    expect(MAX_VERIFIER_REPLACEMENTS).toBe(2);
    expect(state.outcome).toBe("failed");
    expect(state.stagnation).toBeUndefined();
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(coderPrompts).toHaveLength(1);
    expect(plannerPrompts).toHaveLength(1 + MAX_VERIFIER_REPLACEMENTS);
    expect(state.rejectedVerifiers).toEqual([GREP, ...corrections]);
    expect(state.verifications.every((v) => !v.passed && v.inadequateVerifier)).toBe(true);
    for (const command of [GREP, ...corrections]) expect(state.failureReason).toContain(command);
    expect(state.failureReason).toContain("--verify");
    // The bound is persisted, so an interrupted run cannot reset it.
    expect(saved.verifierReplacements).toBe(MAX_VERIFIER_REPLACEMENTS);
    expect(state.approval).toBeUndefined();
  });

  it("refuses at once when the planner repeats a rejected verifier", async () => {
    const { state, plannerPrompts } = await run({ corrections: [GREP] });
    expect(state.outcome).toBe("failed");
    expect(plannerPrompts).toHaveLength(2);
    expect(state.failureReason).toContain("the planner did not name a usable replacement verifier");
    expect(state.approval).toBeUndefined();
  });

  it("still sends a genuinely failing replacement back to the coder as a repair", async () => {
    // "42\n41" satisfies the grep (exit 0, no evidence) but fails the unittest, so the replacement's failure is the coder's to repair.
    const { state, coderPrompts, events } = await run({ extraFiles: { "test_value.py": VALUE_TEST }, values: ["42\n41", "42"] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("python3 -m unittest discover -v");
    expect(events.filter((e) => e.type === "verify-inadequate")).toHaveLength(1);
    expect(state.verifications.map((v) => [v.passed, v.inadequateVerifier === true])).toEqual([[false, true], [false, false], [true, false]]);
  });

  /*
  FNXC:AutonomousRunVerification 2026-12-24-09:40:
  A real masked verifier in the sandbox: `| tail` makes the pipeline exit 0 while unittest reports FAILED (failures=1). It must be a failed verification fed to the coder, never a pass of the wrong value.
  */
  it("treats a test runner whose exit status a pipe masked as failing when the runner reports failures", async () => {
    const masked = "python3 -m unittest discover -v 2>&1 | tail -n 20";
    const { state, coderPrompts } = await run({ extraFiles: { "test_value.py": VALUE_TEST }, plan: masked, values: ["41", "42"] });
    expect(state.verifications[0]).toMatchObject({ command: masked, exitCode: 0, passed: false, evidenceKind: "tests" });
    expect(state.verifications[0]!.outputTail).toContain("FAILED (failures=1)");
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain(masked);
    expect(state.outcome).toBe("success");
    expect(state.verifications.at(-1)).toMatchObject({ command: masked, passed: true });
  });

  it("feeds a failing planner verifier to the coder as before; only an exit-zero result without evidence is the verifier's fault", async () => {
    const { state, coderPrompts, events } = await run({ extraFiles: { "test_value.py": VALUE_TEST }, values: ["41", "42"] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain(GREP);
    expect(events.filter((e) => e.type === "verify-inadequate")).toHaveLength(1);
    expect(state.verifications.at(-1)).toMatchObject({ command: "python3 -m unittest discover -v", passed: true });
  });
});
