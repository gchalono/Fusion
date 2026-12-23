/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:14:
 * Offline crash-recovery coverage for `fn run --resume`. Each scenario kills the run's process with SIGKILL at one point (coding, verification, review, compaction, commit, immediately before delivery) and resumes it in a new process.
 * Invariants checked across the crash: no completed phase runs again, the interrupted step does (verification and review from scratch), assignment and criteria reach the replayed coder verbatim, review rounds and limits continue, every model request is reserved and closed exactly once in the spending guard and its ledger, and only the approved change is committed and delivered.
 * Slow lane: spawns tsx subprocesses and git.
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runPhases } = scenarioRunner("recovery-driver.ts");

interface Recovered {
  exits: Array<{ status: number | null; signal: string | null }>;
  result: any;
}

function recover(name: string): Recovered {
  const recovered = runPhases(name, ["first", "resume"]);
  // The first phase really died (SIGKILL), without recording an outcome.
  expect(recovered.exits[0]).toEqual({ status: null, signal: "SIGKILL" });
  expect(recovered.result.crashed.outcome).toBeNull();
  return recovered;
}

/** Every request in either process was reserved once and closed once; nothing is pending; run record, ledger and state agree; every request carried the output cap. */
function expectSpendingIntact(r: any, abandoned: number): void {
  const budget = r.state.budget;
  expect(budget.reservations).toBe(r.first.length + r.resumed.length);
  expect(budget.settled).toBe(budget.reservations);
  expect(budget.pendingUsd).toBe(0);
  expect(budget.abandoned ?? 0).toBe(abandoned);
  if (abandoned) expect(budget.abandonedUsd).toBeGreaterThan(0);
  expect(r.ledgerRun.pendingUsd).toBe(0);
  expect(r.ledgerRun.committedUsd).toBeCloseTo(budget.committedUsd, 12);
  expect(r.budgetRecord).toMatchObject({ reservations: budget.reservations, settled: budget.settled, pendingUsd: 0 });
  expect(r.budgetRecord.committedUsd).toBeCloseTo(budget.committedUsd, 12);
  expect(new Set([...r.first, ...r.resumed].map((req: any) => req.maxTokens))).toEqual(new Set([4000]));
}

const roles = (requests: Array<{ role: string }>) => requests.map((req) => req.role);

/*
FNXC:AutonomousRunRecovery 2026-12-23-22:59:
Recovery must cooperate with candidate persistence: a snapshot left by the killed process never claims success, and after the resume the final snapshot records the run's real outcome, a patch whose bytes match its recorded hash, the exact base, and (when committed) the committed tree.
*/
function expectCandidateIntact(r: any, { committedTree = true } = {}): void {
  if (r.candidateCrashed) expect(r.candidateCrashed).toMatchObject({ disposition: "in_progress", accepted: false });
  expect(r.candidateFinal).toMatchObject({ disposition: r.state.outcome, accepted: r.state.outcome === "success", baseCommit: r.state.workspace.baseCommit, patchMatches: true });
  if (committedTree && r.commitTree) expect(r.candidateFinal.candidateTreeSha).toBe(r.commitTree);
}

describe("fn run crash recovery (scripted model, real runtime, real SIGKILL)", () => {
  it("replays an interrupted coder turn with the assignment and criteria, keeping the files it wrote and skipping planning", () => {
    const { result: r } = recover("coding");
    expect(r.crashed.cursor).toMatchObject({ step: "code", kind: "initial" });
    expect(r.crashed.completedPhases).toEqual(["preparing", "planning"]);
    expect(roles(r.resumed)).not.toContain("planner");
    expect(r.resumed[0]).toMatchObject({ role: "coder", recovery: true, assignment: true });
    // calc.py was written only before the crash.
    expect(r.files.calc).toContain("return a - b");
    expect(r.state.outcome).toBe("success");
    expect(r.state.verifications.at(-1).passed).toBe(true);
    expect(r.state.reviews.map((review: any) => review.verdict)).toEqual(["approve"]);
    expect(r.state.resumes).toEqual([expect.objectContaining({ phase: "coding", previous: "interrupted", step: "code" })]);
    expect(r.report).toContain("Resumed 1 time");
    expect(r.leftover).toEqual({ planner: 0, coder: 0, reviewer: 0, summarizer: 0 });
    expect(r.again).toMatch(/^ResumeRefusedError: .*already succeeded/);
    expectSpendingIntact(r, 1);
    expectCandidateIntact(r);
  });

  it("remembers repair attempts across a crash, so stagnation detection does not restart", () => {
    const { result: r } = recover("repair-stall");
    expect(r.crashed.cursor).toMatchObject({ step: "verify", repairs: 1 });
    expect(r.crashed.cursor.attempts).toHaveLength(1);
    expect(r.state.outcome).toBe("stalled");
    expect(r.state.stagnation).toMatchObject({ kind: "unchanged_patch", phase: "repair" });
    // S-01: the existing redundant-repair guard detects an unchanged patch
    // immediately from the persisted first attempt. On resume, doing another
    // coder turn would waste budget and is *not* required to detect the stall.
    // Claude-2 independently reproduced this behavior on PR #59 before P-05.
    expect(roles(r.resumed)).toEqual([]);
    expectSpendingIntact(r, 0);
  });

  it("does not dispatch a completed initial coder turn after its atomic checkpoint", () => {
    const { result: r } = recover("completed-coder-checkpoint");
    expect(r.crashed.cursor).toMatchObject({ step: "verify" });
    expect(r.crashed.verifications).toBe(0);
    expect(roles(r.resumed)).toEqual(["reviewer"]);
    expect(r.state.outcome).toBe("success");
    expect(r.state.verifications.at(-1).passed).toBe(true);
    expectSpendingIntact(r, 0);
  });

  it("does not dispatch a completed repair and preserves attempt provenance", () => {
    const { result: r } = recover("completed-repair-checkpoint");
    expect(r.crashed.cursor).toMatchObject({ step: "verify", repairs: 1 });
    expect(r.crashed.cursor.attempts).toHaveLength(1);
    expect(roles(r.resumed)).toEqual(["reviewer"]);
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 0);
  });

  it("runs an interrupted verification again from scratch without replaying the finished coder turn", () => {
    const { result: r } = recover("verification");
    expect(r.crashed.cursor).toMatchObject({ step: "verify" });
    expect(r.crashed.verifications).toBe(0);
    expect(roles(r.resumed)).toEqual(["reviewer"]);
    expect(r.state.verifications).toHaveLength(1);
    expect(r.state.verifications[0].passed).toBe(true);
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 0);
    expectCandidateIntact(r);
  });

  it("re-verifies and re-runs an interrupted review in the same round with the earlier findings, and keeps the reasoning policy", () => {
    const { result: r } = recover("review");
    expect(r.crashed.cursor).toMatchObject({ step: "review" });
    expect(r.crashed.reviews).toBe(1);
    // A fresh independent reviewer, told what round 1 asked for; no coder replay.
    expect(roles(r.resumed)).toEqual(["reviewer"]);
    expect(r.resumed[0].priorFinding).toBe(true);
    expect(r.state.reviews.map((review: any) => [review.round, review.verdict])).toEqual([[1, "revise"], [2, "approve"]]);
    expect(r.state.verifications).toHaveLength(r.crashed.verifications + 1);
    expect(r.state.verifications.at(-1).passed).toBe(true);
    // --thinking on resume is reported and ignored: the run keeps the policy it started with.
    expect(r.events.some((e: string) => e.startsWith("reasoning-options-ignored:"))).toBe(true);
    expect({ mode: r.state.reasoning.mode, ladder: r.state.reasoning.ladder, rung: r.state.reasoning.rung, escalations: r.state.reasoning.escalations })
      .toEqual({ mode: r.crashed.reasoning.mode, ladder: r.crashed.reasoning.ladder, rung: r.crashed.reasoning.rung, escalations: r.crashed.reasoning.escalations });
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 1);
  });

  it("never grants extra review rounds across an interruption, and refuses to resume the unapproved run", () => {
    const { result: r } = recover("review-limit");
    expect(roles(r.resumed)).toEqual(["reviewer"]);
    expect(r.state.reviews).toHaveLength(1);
    expect(r.state.outcome).toBe("unapproved");
    expect(r.state.pushed).toBeFalsy();
    expect(r.again).toMatch(/^ResumeRefusedError: .*review round limit/);
    expectSpendingIntact(r, 1);
  });

  it("charges a compaction summary interrupted in flight at its worst case and replays the coder turn", () => {
    const { result: r } = recover("compaction");
    expect(roles(r.first).at(-1)).toBe("summarizer");
    // The controller compacts at the start of the repair prompt, so the interrupted step is the first repair.
    expect(r.crashed.cursor).toMatchObject({ step: "code", kind: "repair", repairs: 1 });
    expect(r.resumed[0]).toMatchObject({ role: "coder", recovery: true, assignment: true });
    expect(r.state.compactions).toBeUndefined();
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 1);
    expectCandidateIntact(r);
  });

  it("adopts a commit made just before the interruption instead of committing twice", () => {
    const { result: r } = recover("commit");
    expect(r.crashed.phase).toBe("committing");
    expect(r.resumed).toHaveLength(0);
    expect(r.events.some((e: string) => e.startsWith("commit-recovered:"))).toBe(true);
    expect(r.localCommits).toBe(1);
    expect(r.remoteCommits).toBe(1);
    expect(r.state.verifications).toHaveLength(r.crashed.verifications);
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 0);
    expectCandidateIntact(r);
  });

  it("delivers the approved commit after an interruption immediately before delivery, running nothing else again", () => {
    const { result: r } = recover("delivery");
    expect(r.crashed.phase).toBe("delivering");
    expect(r.crashed.completedPhases).toContain("committing");
    expect(r.resumed).toHaveLength(0);
    expect(r.state.verifications).toHaveLength(r.crashed.verifications);
    expect(r.state.reviews).toHaveLength(r.crashed.reviews);
    expect(r.state.pushed).toBe(true);
    expect(r.remoteCommits).toBe(1);
    expect(r.state.outcome).toBe("success");
    expectSpendingIntact(r, 0);
    expectCandidateIntact(r);
  });

  it("refuses to deliver a workspace edited after approval, as a terminal failure", () => {
    const { result: r } = recover("tampered");
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureRecoverable).toBe(false);
    expect(r.state.failureReason).toContain("no longer matches the change approved");
    expect(r.state.pushed).toBeFalsy();
    expect(r.remoteCommits).toBe(0);
    expect(r.again).toMatch(/^ResumeRefusedError: .*terminal failure/);
    // The hand edit is what the workspace now holds; the snapshot preserves it rather than the approved commit.
    expectCandidateIntact(r, { committedTree: false });
  });

  it("treats a provider error that outlasted Pi's retries as recoverable and resumes the coder turn with the assignment", () => {
    const { exits, result: r } = runPhases("provider-error", ["first", "resume"]);
    expect(exits[0]).toEqual({ status: 0, signal: null });
    expect(r.crashed).toMatchObject({ outcome: "failed", cursor: { step: "code" }, completedPhases: ["preparing", "planning"] });
    expect(r.state.resumes).toEqual([expect.objectContaining({ previous: "failed", step: "code", reason: expect.stringContaining("coder model error: 503") })]);
    expect(roles(r.resumed)).not.toContain("planner");
    expect(r.resumed[0]).toMatchObject({ role: "coder", recovery: true, assignment: true });
    expect(r.state.outcome).toBe("success");
    expect(r.state.reviews.map((review: any) => review.verdict)).toEqual(["approve"]);
    expectSpendingIntact(r, 0);
  });

  it("keeps an unapproved run unapproved when a later failure overwrote its outcome: resuming commits locally and never pushes", () => {
    const { result: r } = recover2("unapproved-failed");
    expect(r.crashed.completedPhases).toContain("reviewing");
    expect(r.resumed).toHaveLength(0);
    expect(r.state.reviews).toHaveLength(1);
    expect(r.state.outcome).toBe("unapproved");
    expect(r.events.some((e: string) => e.startsWith("delivery-skipped:"))).toBe(true);
    expect(r.state.pushed).toBeFalsy();
    expect(r.remoteCommits).toBe(0);
    expect(r.localCommits).toBe(1);
    expect(r.again).toMatch(/^ResumeRefusedError: .*review round limit/);
    expectSpendingIntact(r, 0);
  });
});

/** As recover(), for scenarios whose stored state is rewritten after the crash (the crashed summary shows the rewritten outcome). */
function recover2(name: string): Recovered {
  const recovered = runPhases(name, ["first", "resume"]);
  expect(recovered.exits[0]).toEqual({ status: null, signal: "SIGKILL" });
  return recovered;
}
