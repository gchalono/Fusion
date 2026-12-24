/**
 * FNXC:AutonomousRunRecovery 2026-12-24-02:40:
 * Compound failure audit (execution reliability sprint, DealSpec#23): a staged run interrupted during a task's repair must resume exactly like the single-turn loop does.
 * The single loop replays the interrupted repair instruction (with its verification output) and keeps the repair turns already used; the staged phase used to re-issue the task's whole implementation prompt and reset the repair budget, so every interruption bought a fresh budget and dropped the failing output the repair was answering.
 * Real pipeline runs with scripted sessions: attempt 1 verifies T1, implements T2 wrongly, and its repair turn hits a transient provider error (recoverable); attempt 2 resumes the same run.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type AutonomousRunOptions, type RunState } from "../pipeline.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const TRANSIENT = "503 Service Unavailable: upstream overloaded";
// T1 alone passes (notes.txt still holds the base "todo"); T2's "wip" fails until a repair records a finished note.
const VERIFY = "grep -qx 42 value.txt && ! grep -q wip notes.txt";
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const PLAN = json({
  title: "Set value and notes", summary: "Write 42 into value.txt, then record done in notes.txt.", steps: ["value", "notes"],
  files: ["value.txt", "notes.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: VERIFY, installCommand: null, differential: null,
  tasks: [
    { id: "T1", title: "value", dependsOn: [], deliverables: ["value.txt"], acceptance: ["python3 app.py 2 prints 84"] },
    { id: "T2", title: "notes", dependsOn: ["T1"], deliverables: ["notes.txt"], acceptance: ["reading notes.txt returns the single line done"] },
  ],
});

type Reply = { write?: Record<string, string>; error?: string };

function fixture() {
  const fx = valueFixture({ extraFiles: { "notes.txt": "todo\n" } });
  return { remote: fx.remote, scope: { ...fx.scope, changes: { "value.txt": "M" as const, "notes.txt": "M" as const } }, runsRoot: mkdtempSync(join(tmpdir(), "fusion-staged-resume-")) };
}

/** One attempt; the coder's i-th turn answers `coder[i]` (the last entry repeats). */
async function attempt(fx: ReturnType<typeof fixture>, coder: Reply[], extra: Partial<AutonomousRunOptions> = {}) {
  const coderPrompts: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: fx.runsRoot,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, skipReview: true,
    verifyCommand: VERIFY, taskGraph: "required", taskExecution: "staged",
    ...extra,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: PLAN, stopReason: "stop", toolCalls: 0, continuations: 0 };
        const turn = coderPrompts.push(text) - 1;
        const reply = coder[Math.min(turn, coder.length - 1)]!;
        if (reply.error) return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: reply.error };
        for (const [path, content] of Object.entries(reply.write ?? {})) writeFileSync(join(options.cwd, path), content);
        return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent),
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  return { state, coderPrompts, events, saved: JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState };
}

const INTERRUPTED_REPAIR: Reply[] = [{ write: { "value.txt": "42\n" } }, { write: { "notes.txt": "wip\n" } }, { error: TRANSIENT }];

describe("a staged run interrupted during a task's repair", () => {
  it("resumes the interrupted repair with its verification output, not the task's implementation prompt, and keeps T1", async () => {
    const fx = fixture();
    const first = await attempt(fx, INTERRUPTED_REPAIR);
    expect(first.state.outcome).toBe("failed");
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.coderPrompts).toHaveLength(3);
    expect(first.coderPrompts[2]).toContain("Independent verification failed");
    expect(first.saved.stagedTask).toBe("T2");
    expect(Object.keys(first.saved.taskProgress ?? {})).toEqual(["T1"]);
    expect(first.saved.cursor).toMatchObject({ step: "code", kind: "repair", repairs: 1 });

    const second = await attempt(fx, [{ write: { "notes.txt": "done\n" } }], { runId: first.state.runId });
    expect(second.state.outcome).toBe("success");
    expect(second.coderPrompts).toHaveLength(1);
    // The fresh session gets the assignment once (recovery wrapping) and the interrupted instruction: the repair with the failing command.
    expect(second.coderPrompts[0]).toContain("This run was interrupted");
    expect(second.coderPrompts[0]).toContain("Independent verification failed");
    expect(second.coderPrompts[0]).toContain(VERIFY);
    expect(second.coderPrompts[0]).not.toContain("Staged execution: task T2");
    expect(second.coderPrompts[0]).not.toContain("Staged execution: task T1");
    expect(second.events.some((e) => e.type === "task-preserved" && e.message.startsWith("T1"))).toBe(true);
    expect(Object.keys(second.state.taskProgress ?? {}).sort()).toEqual(["T1", "T2"]);
  });

  it("does not grant a fresh repair budget on resume: the repair turns used before the interruption still count", async () => {
    const fx = fixture();
    const first = await attempt(fx, INTERRUPTED_REPAIR, { maxRepairIterations: 1 });
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.saved.cursor).toMatchObject({ kind: "repair", repairs: 1 });
    // The resumed repair still fails; the budget of 1 is already spent by the interrupted repair, so no further coder turn is granted.
    const second = await attempt(fx, [{ write: { "notes.txt": "still wip\n" } }], { runId: first.state.runId, maxRepairIterations: 1 });
    expect(second.state.outcome).not.toBe("success");
    expect(second.coderPrompts).toHaveLength(1);
    expect(second.coderPrompts[0]).toContain("Independent verification failed");
    expect(second.state.failureReason ?? "").toMatch(/after 1 repair attempts|stalled|repair/);
  });

  it("replays the task's implementation prompt when the interruption hit the task turn itself (no regression of the existing resume)", async () => {
    const fx = fixture();
    const first = await attempt(fx, [{ write: { "value.txt": "42\n" } }, { error: TRANSIENT }]);
    expect(first.state.failureRecoverable).toBe(true);
    expect(first.saved.stagedTask).toBe("T2");
    const second = await attempt(fx, [{ write: { "notes.txt": "done\n" } }], { runId: first.state.runId });
    expect(second.state.outcome).toBe("success");
    expect(second.coderPrompts).toHaveLength(1);
    expect(second.coderPrompts[0]).toContain("This run was interrupted");
    expect(second.coderPrompts[0]).toContain("Staged execution: task T2");
    expect(second.coderPrompts[0]).not.toContain("Staged execution: task T1");
  });
});
