/**
 * Post-release functional quality gates: actual Fusion controller, scripted
 * OpenAI-compatible server, OS sandbox and local bare Git. Not a helper mock.
 * These tests cannot be treated as passing until a qualified host runs them.
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();
const { runPhases } = scenarioRunner("recovery-driver.ts");
describe("quality integration: controller-level acceptance and refusal", () => {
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
    expect(r.state.requirements?.[2]).toMatchObject({ id: "REQ-002", source: "planner", covers: ["S-002", "S-003", "S-004"] });
    expect(r.state.requirements?.[2]?.criterion).toMatch(/controller-added: requirements the plan did not cite, quoted verbatim/);
    // FNXC:AutonomousRunPlanning 2026-12-23-23:34: S-001 is the bare "Calculator changes:" label introducing the list (78c23513), so it is citation-exempt; the controller completes the three real requirements, matching covers above.
    expect(r.events.some((e: string) => e.startsWith("plan-normalized:") && /3 uncited requirement\(s\): S-002, S-003, S-004$/.test(e))).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("plan-correction:"))).toBe(false);
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(1);
    // FNXC:AutonomousRunScope 2026-12-23-07:45: an authorized implementation passes the post-turn scope check without a repair turn.
    expect(r.events.some((e: string) => e.startsWith("scope-violation:"))).toBe(false);
    expect(r.coderScopeRepairPrompts).toEqual([]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunPlanning 2026-12-23-18:31: a plan that only exceeds the reviewer's verdict budget is compacted by the controller instead of ending the run; every requirement is still judged.
  it("compacts a plan the planner cannot fit into the reviewer budget, then delivers with per-requirement review", () => {
    const r = runScenario("trace-plan-compacted");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.roleSequence.filter((x: string) => x === "planner").length).toBe(2);
    expect(r.events.filter((e: string) => e.startsWith("plan-correction:"))).toHaveLength(1);
    expect(r.events.some((e: string) => e.startsWith("plan-compacted:"))).toBe(true);
    expect(r.state.requirements?.[1]).toMatchObject({ source: "planner", covers: ["S-002", "S-003", "S-004"] });
    expect(r.state.plan?.acceptanceCriteria.some((c: string) => c.startsWith("Planner judgement"))).toBe(false);
    expect(r.state.pushed).toBe(true);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunPlanning 2026-12-23-09:57:
  Dependency-aware planning: a circular task graph is corrected through the existing bounded loop before any coder dispatch; the valid graph is persisted and the coder receives it in dependency order.
  */
  it("corrects a circular task graph before coding, then plans the waves and delivers", () => {
    const r = runScenario("task-graph-corrected");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const corrections = r.events.filter((e: string) => e.startsWith("plan-correction:"));
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatch(/circular dependency T\d -> T\d -> T\d/);
    expect(r.events).toContain("plan-graph:2 tasks in 2 waves (critical path 2, widest wave 1): T1 -> T2");
    expect(r.state.plan.tasks.map((t: { id: string }) => t.id)).toEqual(["T1", "T2"]);
    expect(r.roleSequence.indexOf("coder")).toBeGreaterThan(r.roleSequence.lastIndexOf("planner"));
    // coderFirstPromptText is JSON-encoded, so the prompt newline appears as a literal backslash-n.
    expect(r.coderFirstPromptText).toContain("Wave 2:\\n- T2 tests and docs [after T1]");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:06:
  Staged execution through the real pipeline: one coder turn per task in dependency order, each verified before the next starts, then one review of the whole change and delivery.
  */
  it("implements and verifies each plan task in its own coder turn before the dependent task, then reviews once and delivers", () => {
    const r = runScenario("staged-tasks");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    const staged = r.events.filter((e: string) => /^task-(start|verified):/.test(e)).map((e: string) => e.replace(/^(task-\w+):(T\d).*/, "$1 $2"));
    expect(staged).toEqual(["task-start T1", "task-verified T1", "task-start T2", "task-verified T2"]);
    expect(Object.keys(r.state.taskProgress)).toEqual(["T1", "T2"]);
    expect(r.state.stagedComplete).toBe(true);
    expect(r.roleSequence.filter((x: string) => x === "reviewer").length).toBeGreaterThan(0);
    expect(r.roleSequence.indexOf("reviewer")).toBeGreaterThan(r.roleSequence.lastIndexOf("coder"));
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:14:
  Evidence-driven replanning through the real pipeline: a staged task failure with controller evidence sends the unverified tasks back to the planner once; the revised graph is executed and delivered.
  */
  it("replans the unverified tasks from a staged failure's evidence, then completes and delivers on the revised graph", () => {
    const r = runScenario("staged-replan");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.some((e: string) => e.startsWith("task-incomplete:T1"))).toBe(true);
    expect(r.events.some((e: string) => e.startsWith("replan-accepted:"))).toBe(true);
    expect(r.state.replans).toHaveLength(1);
    expect(r.state.replans[0]).toMatchObject({ failedTask: "T1", preserved: [] });
    expect(r.state.plan.tasks.find((t: { id: string }) => t.id === "T2").deliverables).toEqual(["test_calc.py", "README.md"]);
    expect(Object.keys(r.state.taskProgress)).toEqual(["T1", "T2"]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:33:
  Context inheritance through the real pipeline: a follow-up of a parent whose plan was not refuted reuses that plan with no planner request, and the plan still passes the normal plan gate before coding.
  */
  it("reuses the parent's accepted plan in a follow-up run without a planner request, then delivers", () => {
    const r = runScenario("inherit-reuse");
    expect(r.parentState.outcome).toBe("blocked");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.state.inherited).toEqual({ parentRunId: r.parentState.runId, mode: "reuse-plan", reasons: [] });
    expect(r.followUpPlannerRequests).toBe(0);
    expect(r.state.plan.title).toBe(r.parentState.plan.title);
    expect(r.state.plan.acceptanceCriteria).toEqual(r.parentState.plan.acceptanceCriteria);
    expect(r.events.some((e: string) => e.startsWith("inherit:reusing the plan of parent run"))).toBe(true);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:36:
  Parallel waves through the real pipeline: two independent tasks with disjoint files run in concurrent coder sessions, one verification covers the wave, then one review and delivery.
  */
  it("runs a wave of independent tasks in concurrent coder sessions with one wave verification, then delivers", () => {
    const r = runScenario("staged-parallel");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.some((e: string) => e.startsWith("wave-start:T2+T3: 2 independent tasks"))).toBe(true);
    expect(r.events.filter((e: string) => /^task-verified:T[23] .* in wave T2\+T3/.test(e))).toHaveLength(2);
    expect(Object.keys(r.state.taskProgress).sort()).toEqual(["T1", "T2", "T3"]);
    expect(r.files["README.md"]).toContain("subtract(5,3) returns 2");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunIntegration 2026-12-23-18:11: scope expansion and staged tasks compose: a planned deliverable inside the envelope is granted during the task's verification and delivered.
  it("grants a staged task's planned deliverable inside the expansion envelope without a repair turn, then delivers", () => {
    const r = runScenario("staged-scope-expansion");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual([]);
    expect(r.events.filter((e: string) => e.startsWith("scope-grant:"))).toEqual(["scope-grant:granted 1 file(s) inside the operator expansion envelope (1/1): helper.py (A, planned)"]);
    expect(Object.keys(r.state.taskProgress).sort()).toEqual(["T1", "T2"]);
    expect(r.coderScopeRepairPrompts).toEqual([]);
    expect(r.remoteBranchFiles).toContain("helper.py");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunScope 2026-12-23-07:45:
  Operator directive after M1 live run 51277139284: file scope is checked after every coder turn, before verification and review; a violation is a repair with the exact paths, kinds and permitted paths, inside the repair budget; a persistent violation stalls and nothing is delivered.
  */
  /*
  FNXC:AutonomousRunSpecOnly 2026-12-23-19:25:
  D-EVAL-1 (release-blocking): a scope without operator behavioral checks is a supported, first-class run; it is verified by repository tests and review, delivered, and reported as not independently established.
  */
  it("runs a spec-only assignment (no operator checks) to delivery and reports its verification basis", () => {
    const r = runScenario("spec-only");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.some((e: string) => e.startsWith("verification-basis:spec-only"))).toBe(true);
    expect(r.state.requirements.filter((x: { source: string }) => x.source === "operator")).toEqual([]);
    expect(r.state.behaviorEvidence).toMatchObject({ oracle: "none", observations: [] });
    expect(r.state.behaviorEvidence.tree).toBe(r.state.approval.tree);
    expect(r.report).toContain("**Verification basis:** spec-only");
    expect(r.report).toContain("correctness is not independently established");
    expect(r.remoteBranchFiles).toEqual(expect.arrayContaining(["calc.py", "test_calc.py", "README.md"]));
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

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
  FNXC:AutonomousRunScope 2026-12-23-09:44:
  Controlled expansion: a file inside the operator's expansion envelope is granted without a repair turn, persisted in run state and delivered; a file outside it is repaired exactly as without an envelope.
  */
  it("grants a file inside the operator expansion envelope without a repair turn, then reviews and delivers it", () => {
    const r = runScenario("scope-expansion-grant");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual([]);
    expect(r.events.filter((e: string) => e.startsWith("scope-grant:"))).toEqual(["scope-grant:granted 1 file(s) inside the operator expansion envelope (1/2): helper.py (A, unplanned)"]);
    expect(r.state.scopeGrants).toEqual([{ path: "helper.py", action: "A", anticipated: false }]);
    expect(r.coderScopeRepairPrompts).toEqual([]);
    expect(r.coderFirstPromptText).toContain("Controlled expansion: the operator also allows the controller to grant up to 2 additional file(s) (A/M) under: helper.py, lib/.");
    expect(r.remoteBranchFiles).toContain("helper.py");
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("repairs a file outside the operator expansion envelope exactly as without an envelope, and grants nothing", () => {
    const r = runScenario("scope-expansion-outside");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("scope-violation:"))).toEqual(["scope-violation:file scope refused the change after the coder turn: helper.py (unauthorized-path)"]);
    expect(r.events.some((e: string) => e.startsWith("scope-grant:"))).toBe(false);
    expect(r.state.scopeGrants).toBeUndefined();
    expect(r.coderScopeRepairPrompts).toHaveLength(1);
    expect(r.coderScopeRepairPrompts[0]).toContain("outside what the controlled expansion can grant");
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
    // Bounded: the first session and two fresh recovery sessions, each refused after MAX_INVALID_WORKER_BATCHES + 1 invalid batches.
    expect(r.events.filter((e: string) => e.startsWith("coder-session-recovered:"))).toHaveLength(2);
    expect(r.roleSequence.filter((x: string) => x === "coder")).toHaveLength(12);
    expect(r.state.commit).toBeUndefined();
  });

  it("replaces a coder session poisoned by malformed calls and completes in the fresh session", () => {
    const r = runScenario("worker-invalid-session-recovered");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("coder-session-recovered:"))).toHaveLength(1);
    expect(r.state.coderSessionRecoveries).toBe(1);
    expect(r.remoteBranchFiles.filter((f: string) => f.startsWith("NOT_EXECUTED"))).toEqual([]);
    expect(r.state.pushed).toBe(true);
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

  /*
  FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15:
  Acceptance finding S1 (DealSpec#23 comment 8014014006), live traced probe configuration: a retry that cites only a behavior probe cannot support tests, documentation or maintainability criteria.
  They stay unsupported after the one evidence request, become unmet with a coder issue, and the change is approved only on criterion-relevant evidence.
  */
  it("does not let a probe that assesses another category support a met criterion, even on the evidence retry", () => {
    const r = runScenario("review-evidence-irrelevant");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-requested:"))).toHaveLength(1);
    expect(r.events.filter((e: string) => e.startsWith("probe-evidence-missing:"))).toEqual(["probe-evidence-missing:criteria 2, 3, 4, 5 still cite no executed probe; treated as unmet"]);
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "approve"]);
    expect(r.state.reviews[0].criteria.filter((c: { met: boolean }) => !c.met).map((c: { id: number }) => c.id)).toEqual([2, 3, 4, 5]);
    expect(r.state.reviews[0].issues.some((i: string) => i.includes("Criteria 2, 3, 4, 5 could not be demonstrated by any executed probe"))).toBe(true);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15: acceptance S2. Requirement-map restate together with probe-mode executed evidence (the live spec-only csvstats path): one restate, no probe-evidence request, every cited requirement recorded met.
  it("restates a probe-mode traced approval that cites recorded probes but omits the per-requirement map, then delivers", () => {
    const r = runScenario("review-map-restate-probed");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("review-malformed:"))).toHaveLength(1);
    expect(r.events.find((e: string) => e.startsWith("review-malformed:"))).toContain('criterion 3 cites requirements S-002, S-003, S-004 but "requirements" does not mark S-002, S-003, S-004 met');
    expect(r.events.some((e: string) => e.startsWith("probe-evidence-requested:"))).toBe(false);
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["approve"]);
    expect(r.state.reviews[0].criteria.every((c: { met: boolean; evidence: string }) => c.met && /\bP[1-4]\b/.test(c.evidence))).toBe(true);
    expect(r.state.reviews[0].criteria[2].requirements).toEqual({ "S-002": true, "S-003": true, "S-004": true });
    expect(r.state.approval).toBeDefined();
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  /*
  FNXC:AutonomousRunReview 2026-12-24-01:40:
  Live run 51481197233 replayed through the real controller, sandbox and probe-mode reviewer (DealSpec#23 comments 8016220330 and 8016311120): a controller-confirmed defect reaches the coder despite an assessment that stayed incomplete, approval waits for a fresh verified review of the repaired candidate, and the run delivers.
  */
  it("repairs a controller-confirmed defect although the review assessment stayed incomplete, then delivers after a fresh review", () => {
    const r = runScenario("review-incomplete-repair");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("review-assessment-incomplete:"))).toEqual([
      "review-assessment-incomplete:criteria 5 lack an explicit criterion-specific assessment; asking for targeted completion 1/2",
      "review-assessment-incomplete:criteria 5 lack an explicit criterion-specific assessment; asking for targeted completion 2/2",
    ]);
    // FNXC:AutonomousRunReview 2026-12-25-04:34: no final-verdict turn exists any more; the round stays incomplete because criterion 5 is still unassessed after both completion turns.
    expect(r.events.find((e: string) => e.startsWith("review-assessment-escalated:"))).toContain("criteria 5 remained unassessed");
    expect(r.events.some((e: string) => e.startsWith("review-verdict-assembled:"))).toBe(false);
    expect(r.events.filter((e: string) => e.startsWith("review-incomplete-repair:"))).toHaveLength(1);
    expect(r.events.some((e: string) => e.startsWith("review-escalated:"))).toBe(false);
    const [first, second] = r.state.reviews;
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["revise", "approve"]);
    expect(first.findings[0]).toMatchObject({ id: "R1-F1", validation: { status: "confirmed", exitCode: 1 } });
    expect(first.incompleteAssessment).toMatchObject({ noFinalVerdict: false, routedFindings: ["R1-F1"] });
    expect(first.incompleteAssessment.gaps.map((g: { criterion: number }) => g.criterion)).toEqual([5]);
    expect(first.issues).toHaveLength(1);
    expect(first.issues[0]).toContain("[R1-F1 major, criteria 1] calc.py:5 subtract(7, 0) returns 0 instead of 7");
    expect(first.criteria.find((c: { id: number }) => c.id === 1).met).toBe(false);
    // The approval rests on the second round's own probes of the repaired tree, not on round-1 evidence.
    expect(second.diffSha256).not.toBe(first.diffSha256);
    expect(r.state.approval.diffSha256).toBe(second.diffSha256);
    expect(r.state.verifications.length).toBeGreaterThanOrEqual(2);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("does not spend a probe-evidence turn on a round whose assessment escalated", () => {
    const r = runScenario("review-incomplete-escalated");
    expect(r.state.outcome, r.state.failureReason).toBe("review_escalated");
    expect(r.events.filter((e: string) => e.startsWith("review-assessment-incomplete:"))).toHaveLength(2);
    expect(r.events.some((e: string) => e.startsWith("probe-evidence-requested:"))).toBe(false);
    expect(r.state.reviews[0].incompleteAssessment.gaps.map((g: { criterion: number }) => g.criterion)).toEqual([5]);
    expect(r.state.approval).toBeUndefined();
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  // FNXC:AutonomousRunReview 2026-12-25-04:34: formerly the D3 final-verdict request; the controller now assembles the verdict from the completed matrix without asking the reviewer again.
  it("assembles the verdict once the matrix is complete, without a further reviewer turn, then repairs the confirmed defect on the ordinary path", () => {
    const r = runScenario("review-assembled-verdict");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.filter((e: string) => e.startsWith("review-assessment-incomplete:"))).toHaveLength(2);
    expect(r.events.filter((e: string) => e.startsWith("review-verdict-assembled:"))[0]).toContain('assembled the final verdict "revise"');
    expect(r.events.some((e: string) => e.startsWith("review-assessment-escalated:"))).toBe(false);
    expect(r.events.some((e: string) => e.startsWith("review-incomplete-repair:"))).toBe(false);
    const [first, second] = r.state.reviews;
    expect(first.incompleteAssessment).toBeUndefined();
    expect(first.findings[0]).toMatchObject({ id: "R1-F1", validation: { status: "confirmed" } });
    expect(first.issues.some((i: string) => i.includes("subtract(7, 0) returns 0 instead of 7"))).toBe(true);
    expect(r.state.approval.diffSha256).toBe(second.diffSha256);
    expect(second.priorFindingChecks).toEqual([{ id: "R1-F1", round: 1, status: "resolved" }]);
    expect(r.leftover).toMatchObject({ planner: 0, coder: 0, reviewer: 0 });
  });

  it("accepts a successful inspection of the changed sources as maintainability evidence without a completion or probe request", () => {
    const r = runScenario("review-inspection-evidence");
    expect(r.state.outcome, r.state.failureReason).toBe("success");
    expect(r.events.some((e: string) => e.startsWith("review-assessment-incomplete:"))).toBe(false);
    expect(r.events.some((e: string) => e.startsWith("probe-evidence-requested:"))).toBe(false);
    expect(r.state.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["approve"]);
    expect(r.state.reviews[0].criteria[4].evidence).toContain("P4 read calc.py");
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
    expect(r.state.failureReason).toMatch(/^specification exceeds supported review capacity: judging its 400 requirements/);
    expect(r.roleSequence).toEqual([]);
    expect(r.state.commit).toBeUndefined();
  });

  /*
  FNXC:AutonomousRunVerification 2026-12-23-23:28:
  The planner's superficial verifier is still rejected and never counted as evidence, but it no longer ends the run: the seed repository has its own unittest suite, so the inadequate verifier is replaced by it (verifier-adequacy.test.ts) and verification rests on executed tests.
  The former "no reviewer, no approval, not success" assertions held only because nothing recovered, and are removed with that behavior; whether this scenario's run is approved is now the review's decision, not the verifier's.
  */
  it("rejects superficial exit-zero verification and verifies with the repository's own tests instead", () => {
    const r = runScenario("quality-no-test-evidence");
    expect(r.state.verifications.length).toBeGreaterThan(1);
    expect(r.state.verifications[0]).toMatchObject({
      evidenceKind: "unsubstantiated", passed: false, testCountProven: false, inadequateVerifier: true,
    });
    expect(r.state.rejectedVerifiers).toEqual(["python3 -c \"import calc; print(calc.add(2,3))\""]);
    expect(r.state.verifySource).toBe("detected");
    expect(r.state.verifications.at(-1)).toMatchObject({ command: "python3 -m unittest discover -v", evidenceKind: "tests", passed: true, testCountProven: true });
    expect(r.events.some((e: string) => e.startsWith("verify-inadequate:"))).toBe(true);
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
