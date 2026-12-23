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
    // FNXC:AutonomousRunScope 2026-12-23-07:45: an authorized implementation passes the post-turn scope check without a repair turn.
    expect(r.events.some((e: string) => e.startsWith("scope-violation:"))).toBe(false);
    expect(r.coderScopeRepairPrompts).toEqual([]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunScope 2026-12-23-07:45:
  Operator directive after M1 live run 51277139284: file scope is checked after every coder turn, before verification and review; a violation is a repair with the exact paths, kinds and permitted paths, inside the repair budget; a persistent violation stalls and nothing is delivered.
  */
  it("returns an unauthorized file to the coder before review, then reviews and delivers the repaired change", () => {
    const r = runScenario("scope-repair");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual(["scope-violation:file scope refused the change after the coder turn: helper.py (unauthorized-path)"]);
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    const prompt = r.coderScopeRepairPrompts[0];
    expect(prompt).toContain("- helper.py: unauthorized-path");
    for (const line of ["- README.md (A)", "- calc.py (M)", "- test_calc.py (M)"]) expect(prompt).toContain(line);
    // The reviewer saw only the repaired change: its first request comes after the last coder turn.
    expect(r.roleSequence.indexOf("reviewer")).toBeGreaterThan(r.roleSequence.lastIndexOf("coder"));
    expect(r.remoteBranchFiles).not.toContain("helper.py");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunScope 2026-12-23-08:04:
  Operator directive (Claude-2 R1-a): scope is checked again after verification, before review; a file the test command writes is routed into the same bounded repair loop, attributed to the verification command, and the coder sees the permitted paths before its first turn.
  */
  it("returns a file written by the test command to the coder after verification, naming the command, then delivers without it", () => {
    const r = runScenario("scope-after-verify");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual(["scope-violation:file scope refused the change after verification (python3 -m unittest discover -v): state.json (unauthorized-path)"]);
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    const prompt = r.coderScopeRepairPrompts[0];
    expect(prompt).toContain("after verification, before review");
    expect(prompt).toContain("These files appeared while the controller ran the verification command `python3 -m unittest discover -v`");
    expect(prompt).toContain("- state.json: unauthorized-path");
    expect(r.coderFirstPromptText).toContain("File scope: only these operator-permitted paths may be created (A) or modified (M)");
    for (const line of ["- README.md (A)", "- calc.py (M)", "- test_calc.py (M)"]) expect(r.coderFirstPromptText).toContain(line);
    expect(r.roleSequence.indexOf("reviewer")).toBeGreaterThan(r.roleSequence.lastIndexOf("coder"));
    expect(r.remoteBranchFiles).not.toContain("state.json");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunReview 2026-12-23-08:04:
  Operator directive: a reviewer that reverses a rejection without new implementation changes or test evidence must justify it explicitly; an unjustified reversal is restated once and then escalated, a justified one is approved and its evidence recorded.
  */
  it("escalates an approval that reverses the previous same-diff rejection without justification", () => {
    const r = runScenario("review-reversal-unjustified");
    expect(r.state.outcome, r.state.failureReason).toBe("review_escalated");
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "revise"]);
    expect(r.state.reviews[1].escalation).toMatch(/approves criteria 1 that round 1 judged unmet on this identical diff/);
    expect(r.reviewerPrompts[1]).toContain("This diff is byte-identical to the one round 1 reviewed, which judged criteria 1 unmet");
    // Review escalation may preserve an unapproved candidate commit locally for inspection.
    expect(r.state.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(r.state.pushed).toBeFalsy();
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunReview 2026-12-23-08:11: Claude-2 review of 78e19ad8: the live flip happened inside one round (first answer revise, findings re-check approve), so the re-check is held to the first answer's unmet criteria.
  it("keeps a first-answer rejection when the same round's re-check approves without justification", () => {
    const r = runScenario("review-reversal-in-round");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.some((e: string) => e.startsWith("findings-recheck:"))).toBe(true);
    expect(r.reviewerPrompts[1]).toContain("your first answer in this round judged unmet");
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "approve"]);
    expect(r.state.reviews[1].reversals).toEqual([{ criterion: 1, evidence: "python3 subtract_cli.py 5 3 printed 2 and -1 1 printed -2; round 1 misread the CLI entry point" }]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("approves a justified reversal of the previous same-diff rejection and records its evidence", () => {
    const r = runScenario("review-reversal-justified");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "approve"]);
    expect(r.state.reviews[1].reversals).toEqual([{ criterion: 1, evidence: "python3 subtract_cli.py 5 3 printed 2 and -1 1 printed -2; round 1 misread the CLI entry point" }]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunProvider 2026-12-23-08:30:
  M1-B live run 51284781456 failed its first coder turn on worker arguments with an extra "timeout" key. An invalid call is answered with an error tool result naming the contract, nothing in that batch executes, and only a bounded number of invalid batches are answered per turn.
  */
  it("answers a worker call with an extra key with a contract error, runs nothing from that batch, and continues to delivery", () => {
    const r = runScenario("worker-extra-key");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const results = [...new Set(r.coderToolResults as string[])];
    expect(results.some((t) => t.includes('invalid worker call: unsupported argument(s) \\"cwd\\"'))).toBe(true);
    expect(results.some((t) => t.includes("not executed: another call in the same batch was invalid"))).toBe(true);
    expect(r.remoteBranchFiles).not.toContain("package.json");
    expect(r.remoteBranchFiles.filter((f: string) => f.startsWith("NOT_EXECUTED"))).toEqual([]);
    expect(r.events.some((e: string) => e.startsWith("scope-violation:"))).toBe(false);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("fails the turn after the bounded number of invalid worker batches, executing none of them", () => {
    const r = runScenario("worker-invalid-persistent");
    expect(r.state.outcome).not.toBe("success");
    expect(r.state.failureReason).toMatch(/invalid worker command: unsupported argument\(s\) "cwd"/);
    expect(r.roleSequence.filter((x: string) => x === "coder")).toHaveLength(4);
    expect(r.state.commit).toBeUndefined();
  });

  /*
  FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56:
  M1-B live run 51298429950: the implementation command was rejected for an extra "timeout", never resent, and the coder concluded file creation was "not persisting".
  A numeric time limit is now dropped and the command runs (reported); a BLOCKED conclusion while rejected commands remain unexecuted is checked against the controller's workspace observation and sent back once.
  */
  it("executes a worker call whose only extra key is a numeric time limit and reports the ignored key", () => {
    const r = runScenario("worker-time-limit-repaired");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const results = r.coderToolResults as string[];
    expect(results.some((t) => t.includes("repaired-ran") && t.includes('the controller ignored unsupported argument(s) \\"timeout\\"'))).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("agent-error:"))).toBe(false);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("sends a BLOCKED conclusion back once when a rejected command never ran, and the run then delivers", () => {
    const r = runScenario("blocked-after-rejected");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.state.blockedChallenges).toBe(1);
    expect(r.events.filter((e: string) => e.startsWith("blocked-challenge:"))).toHaveLength(1);
    expect(r.events.some((e: string) => e.startsWith("blocked-workspace-observed:") && e.includes("no file differs from the base commit") && e.includes("1 rejected command(s) never executed"))).toBe(true);
    expect(r.coderBlockedChallengePrompts).toHaveLength(1);
    expect(r.coderBlockedChallengePrompts[0]).toContain("cat > 'calc.py' <<'FUSION_EOF' …");
    expect(r.coderBlockedChallengePrompts[0]).toContain("The controller inspected the workspace itself: no file differs from the base commit");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("accepts a repeated BLOCKED after the single verification and challenges no further", () => {
    const r = runScenario("blocked-after-rejected-persists");
    expect(r.state.outcome).toBe("blocked");
    expect(r.state.failureReason).toBe("coder reported blocked: still not persisting");
    expect(r.state.blockedChallenges).toBe(1);
    expect(r.events.filter((e: string) => e.startsWith("blocked-challenge:"))).toHaveLength(1);
    expect(r.state.commit).toBeUndefined();
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-23-10:12:
  M1-A (test-app PR #6) was approved on "the diff and tests appeared adequate". A traced probe review must cite controller probe ids for every met criterion.
  */
  it("asks the reviewer once for executed evidence and delivers when the retry cites a real probe", () => {
    const r = runScenario("review-evidence-recovered");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-requested:"))).toHaveLength(1);
    expect(r.events.some((e: string) => e.startsWith("probe-evidence-missing:"))).toBe(false);
    expect(r.reviewerPrompts[0]).toContain("cite the probe ids that demonstrate it");
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["approve"]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("turns an approval that cites no non-trivial executed probe into a revision the coder acts on, then delivers on evidence", () => {
    const r = runScenario("review-evidence-missing");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-missing:"))).toHaveLength(1);
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "approve"]);
    expect(r.state.reviews[0].issues.some((i: string) => i.includes("could not be demonstrated by any executed probe"))).toBe(true);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("stops a persistent scope violation through the repair-loop stagnation rules, without review or delivery", () => {
    const r = runScenario("scope-persistent");
    expect(r.state.outcome, r.state.failureReason).toBe("stalled");
    expect(r.state.stagnation).toMatchObject({ phase: "repair", kind: "unchanged_patch" });
    expect(r.state.stagnation.evidence).toContain("failing check: scope");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toHaveLength(3);
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).toBeFalsy();
  });

  /*
  FNXC:AutonomousRunScope 2026-12-23-07:58:
  Live run 51277139284 created src/service.js (outside the M1 allowlist) in its second coder turn, after review round 1 returned REVISE, and was refused only at approval three review rounds later.
  The replay covers the recorded planner, first coder turn, first review round and second coder turn: the per-turn scope check must return the file to the coder before any further review.
  */
  it("replays M1 live run 51277139284 offline: its src/service.js is returned to the coder as a scope repair before re-review", () => {
    const r = runScenario("scope-recorded-m1");
    const detail = `${r.state.outcome}: ${r.state.failureReason}; last events ${JSON.stringify(r.events.slice(-6))}`;
    expect(r.roleSequence.slice(0, 2), detail).toEqual(["planner", "planner"]);
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict), detail).toEqual([]);
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:")), detail).toEqual(["scope-violation:file scope refused the change after the coder turn: src/service.js (unauthorized-path)"]);
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    expect(r.coderScopeRepairPrompts[0]).toContain("- src/service.js: unauthorized-path");
    expect(r.coderScopeRepairPrompts[0]).toContain("- src/store.js (A)");
    expect(r.roleSequence).not.toContain("reviewer");
    expect(r.state.outcome).toBe("blocked");
    expect(r.state.commit).toBeUndefined();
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
