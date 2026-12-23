/**
 * Post-release functional quality gates: actual Fusion controller, scripted
 * OpenAI-compatible server, OS sandbox and local bare Git. Not a helper mock.
 * These tests cannot be treated as passing until a qualified host runs them.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ExchangeRecording } from "../exchange-recorder.js";
import type { Message } from "../wire-provider.js";
import { scenarioRunner } from "./fixtures/run-scenario.js";
import { CALC_FIXED, CALC_TEST, roleOf } from "./fixtures/scenario-kit.js";

// Requests repeat the full history. Pair each scripted call only with its own
// tool reply in the next coder request, even when the two errors are identical.
function coderTrace(path: string) {
  const recording: ExchangeRecording = JSON.parse(readFileSync(path, "utf8"));
  const turns = recording.exchanges.flatMap(({ requestBody, response }) => {
    const request = JSON.parse(requestBody);
    if (roleOf(request) !== "coder") return [];
    const { choices } = response as { choices: { message: Message }[] };
    return [{ messages: request.messages as Message[], answer: choices[0].message }];
  });
  const ids = new Set<string>();
  return turns.map(({ answer }, i) => ({
    text: answer.content,
    calls: (answer.tool_calls ?? []).map(({ id, function: fn }) => {
      expect(fn.name).toBe("worker");
      expect(id).toBeTruthy();
      expect(ids.has(id)).toBe(false);
      ids.add(id);
      const replies = turns[i + 1]?.messages.filter(m => m.role === "tool" && m.tool_call_id === id);
      expect(replies, "missing or ambiguous worker reply for " + id).toHaveLength(1);
      return { command: JSON.parse(fn.arguments).command as string, reply: JSON.parse(replies![0].content!) };
    }),
  }));
}

const { runScenario } = scenarioRunner();
const { runPhases } = scenarioRunner("recovery-driver.ts");
describe("quality integration: controller-level acceptance and refusal", () => {
  it("replays M1-B's exact invalid first coder call, executes no batch member, then continues successfully", () => {
    const r = runScenario("worker-extra-key");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const turns = coderTrace(r.state.recordExchanges);
    expect(turns[0].calls.map(c => c.reply.error)).toEqual([
      expect.stringContaining('invalid worker call: unsupported argument(s) "timeout"'),
      expect.stringContaining("not executed: another call in the same batch was invalid"),
    ]);
    expect(r.remoteBranchFiles).not.toContain("package.json");
    expect(r.remoteBranchFiles.filter((f: string) => f.startsWith("NOT_EXECUTED"))).toEqual([]);
    // One rejected batch, three successful file writes, then the completion response.
    expect(turns).toHaveLength(5);
    for (const turn of turns.slice(1, 4)) expect(turn.calls).toMatchObject([{ reply: { exit: 0, timedOut: false } }]);
    expect(turns[4].text).toBe("STATUS: DONE");
  });

  it("bounds persistent invalid worker batches and executes none of them", () => {
    const r = runScenario("worker-invalid-persistent");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/invalid worker command: unsupported argument\(s\) "timeout"/);
    expect(r.roleSequence.filter((x: string) => x === "coder")).toHaveLength(4);
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
  });

  it("does not accept M1-B's unsupported persistence claim after a successful write and read", () => {
    const r = runScenario("worker-m1b-state-confusion");
    expect(r.state.recordExchanges, r.state.failureReason).toBeTruthy();
    const turns = coderTrace(r.state.recordExchanges);
    const beforeBlock = turns.slice(0, 7).flatMap(t => t.calls);
    expect(beforeBlock, r.state.failureReason).toHaveLength(7);
    for (const { command, reply } of beforeBlock.slice(0, 2)) {
      expect(command).toContain("> rejected.txt");
      expect(reply.error).toContain('invalid worker call: unsupported argument(s) "timeout"');
      expect(reply.error).toContain("Nothing in this batch was executed");
      expect(reply).not.toHaveProperty("exit");
    }
    // The missing tests really failed. Neither a timeout nor an error reply is a command exit.
    for (const { reply } of beforeBlock.slice(2, 4)) {
      expect(reply.timedOut).toBe(false);
      expect(reply.exit).toBeGreaterThan(0);
    }
    expect(beforeBlock.slice(4)).toMatchObject([
      { command: "test ! -e rejected.txt", reply: { exit: 0, timedOut: false } },
      { command: "printf '%s\\n' hi > calc.py", reply: { exit: 0, timedOut: false } },
      { command: "cat calc.py", reply: { exit: 0, timedOut: false, output: "hi\n" } },
    ]);
    expect(turns[7].text).toMatch(/^STATUS: BLOCKED: .*file creation commands are not persisting/);
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(turns.slice(8).flatMap(t => t.calls).map(c => c.reply)).toMatchObject(
      Array.from({ length: 3 }, () => ({ exit: 0, timedOut: false })),
    );
    expect(turns.at(-1)?.text).toBe("STATUS: DONE");
    expect(r.state.verifications.at(-1)).toMatchObject({ passed: true, testCountProven: true });
    expect(r.state.reviews.at(-1)?.verdict).toBe("approve");
    expect(r.state.pushed).toBe(true);
    expect(r.remoteBranchFiles).not.toContain("rejected.txt");
    // Both Python files already exist in the seed. Inspect the delivered blobs, not just their names.
    const git = (...args: string[]) => execFileSync("git", args, { cwd: r.state.repo, encoding: "utf8" });
    const head = git("rev-parse", "refs/heads/" + r.state.workspace.branch).trim();
    expect(head).toBe(r.state.commit);
    expect(git("show", head + ":calc.py")).toBe(CALC_FIXED);
    expect(git("show", head + ":test_calc.py")).toBe(CALC_TEST);
    expect(git("show", head + ":README.md")).toContain("subtract(5, 3) returns 2");
  });

  it("corrects one malformed plan and delivers through real verification and review", () => {
    const r = runScenario("quality-plan-corrects");
    expect(r.state.outcome).toBe("success");
    expect(r.state.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.state.requirements?.[0]?.controllerProof?.tree).toBe(r.state.approval?.tree);
    expect(r.state.requirements?.[1]?.controllerProof).toBeUndefined();
    expect(r.state.verifications.at(-1)?.evidenceKind).toBe("tests");
    expect(r.state.verifications.at(-1)?.testCountProven).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(true);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.remoteBranches).toContain(r.state.workspace.branch);
    expect(r.leftover).toMatchObject({planner: 0, coder: 0, reviewer: 0});
  });

  it("refuses two malformed planner responses before any coder dispatch or delivery", () => {
    const r = runScenario("quality-plan-refuses");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/planner did not provide a usable plan/);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.roleSequence).not.toContain("coder");
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-03:56: M1 run 51236857612 remediation through the real controller: inventory, per-requirement review, explicit capacity refusal.
  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: an uncited plan is completed by the controller instead of corrected (M1 run 51257291642 remediation), so a single planner turn reaches delivery.
  it("completes an uncited plan with a verbatim controller obligation, then delivers with per-requirement review", () => {
    const r = runScenario("trace-plan-completes");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.state.plan?.requirementInventory?.map((x: { id: string }) => x.id)).toEqual(["S-001", "S-002", "S-003", "S-004"]);
    expect(r.state.requirements?.[2]).toMatchObject({ id: "REQ-002", source: "planner", covers: ["S-001", "S-002", "S-003", "S-004"] });
    expect(r.state.requirements?.[2]?.criterion).toMatch(/controller-added: requirements the plan did not cite, quoted verbatim/);
    expect(r.events.some((e: string) => e.startsWith("plan-normalized:") && /4 uncited requirement\(s\): S-001, S-002, S-003, S-004/.test(e))).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(false);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(1);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-05:54: both failed M1 live runs' first planner answers, replayed through the real controller with the real M1 allowlist, are accepted without a correction and reach the coder with every required requirement traced.
  it.each([["trace-recorded-m1", 33], ["trace-recorded-m1-2", 20]] as const)("%s: the recorded first M1 plan is accepted and handed to the coder with full traceability", (scenarioName, plannerEntries) => {
    const r = runScenario(scenarioName);
    expect(r.roleSequence.slice(0, 2), r.state.failureReason).toEqual(["planner", "coder"]);
    expect(r.state.outcome).toBe("blocked");
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(false);
    const planner = (r.state.requirements ?? []).filter((x: { source: string }) => x.source === "planner");
    expect(planner.length).toBeGreaterThanOrEqual(plannerEntries);
    const covered = new Set(planner.flatMap((x: { covers?: string[] }) => x.covers ?? []));
    expect(covered.size).toBeGreaterThanOrEqual(50);
    for (const id of ["S-001", "S-005", "S-055"]) expect(covered.has(id)).toBe(true);
    expect(r.plannerLastPrompts[0]).toContain("S-070 (enforced by the controller's file-scope check; no citation needed)");
    expect(r.coderFirstPrompt).toContain("Stable requirement identifiers (do not omit any)");
    expect(r.state.commit).toBeUndefined();
  });

  it("refuses an assignment beyond review capacity before any planner request", () => {
    const r = runScenario("trace-over-capacity");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/^specification exceeds supported review capacity: judging its 401 requirements/);
    expect(r.roleSequence).toEqual([]);
    expect(r.state.commit).toBeUndefined();
  });

  it("rejects superficial exit-zero verification instead of approving or pushing", () => {
    const r = runScenario("quality-no-test-evidence");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.verifications.length).toBeGreaterThan(0);
    expect(r.state.verifications[0]).toMatchObject({
      evidenceKind: "unsubstantiated", passed: false, testCountProven: false,
    });
    expect(r.state.approval).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
    expect(r.roleSequence).not.toContain("reviewer");
  });

  it("preserves stable requirement identity and verification origin across real process interruption", () => {
    const { exits, result: r } = runPhases("verification", ["first", "resume"]);
    expect(exits[0]).toEqual({ status: null, signal: "SIGKILL" });
    expect(r.crashed?.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.state.requirements?.map((x: {id:string}) => x.id)).toEqual(["OP-001", "REQ-001"]);
    expect(r.crashed.verifySource).toBe("planner");
    expect(r.state.verifySource).toBe("planner");
    expect(r.state.outcome).toBe("success");
    expect(r.state.verifications.at(-1)?.passed).toBe(true);
    expect(r.remoteCommits).toBe(0);
  });
});
