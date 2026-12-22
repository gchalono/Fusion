import { describe, expect, it } from "vitest";
import { detectRepairStagnation, detectReviewStagnation, failureSignature, findingKey, type RepairAttempt, type ReviewRoundSnapshot } from "../stagnation.js";

const fail = (diff: string, signature = "sig-a"): RepairAttempt => ({ diffSha256: diff, outcome: "tests", signature });

describe("failureSignature", () => {
  it("ignores durations, timestamps, addresses and temp paths between identical failures", () => {
    const a = failureSignature("FAILED test_add - assert 1 == 2\n1 failed in 0.12s at 2026-12-21T09:00:01Z obj 0x7f3a /tmp/fusion-x1/repo/t.py", 1, false);
    const b = failureSignature("FAILED test_add - assert 1 == 2\n1 failed in 3.40s at 2026-12-21T09:05:59Z obj 0x55aa /tmp/fusion-y9/repo/t.py", 1, false);
    expect(a).toBe(b);
  });

  it("distinguishes a different failure, exit code or a timeout", () => {
    const base = failureSignature("FAILED test_add - assert 1 == 2", 1, false);
    expect(failureSignature("FAILED test_sub - assert 3 == 4", 1, false)).not.toBe(base);
    expect(failureSignature("FAILED test_add - assert 1 == 2", 2, false)).not.toBe(base);
    expect(failureSignature("FAILED test_add - assert 1 == 2", null, true)).not.toBe(base);
  });
});

describe("detectRepairStagnation", () => {
  it("needs at least one repair and a failing latest attempt", () => {
    expect(detectRepairStagnation([fail("d1")])).toBeUndefined();
    expect(detectRepairStagnation([fail("d1"), { diffSha256: "d1", outcome: "pass" }])).toBeUndefined();
  });

  it("detects a repair that left the patch unchanged", () => {
    // One repair turn is not evidence: the reasoning escalation gets the second repair turn first.
    expect(detectRepairStagnation([fail("d1", "x"), fail("d1", "x")])).toBeUndefined();
    expect(detectRepairStagnation([fail("d0", "w"), fail("d1", "x"), fail("d1", "x")])).toMatchObject({ kind: "unchanged_patch", phase: "repair" });
  });

  it("treats an unchanged patch whose failure changed as progress (an install, build or codegen changes no tracked file)", () => {
    expect(detectRepairStagnation([fail("d0", "w"), fail("d1", "x"), fail("d1", "y")])).toBeUndefined();
    expect(detectRepairStagnation([fail("d0", "w"), fail("d1", "x"), { diffSha256: "d1", outcome: "differential", signature: "x" }])).toBeUndefined();
  });

  it("detects a repair that reverted to an earlier patch", () => {
    expect(detectRepairStagnation([fail("d1", "x"), fail("d2", "y"), fail("d1", "x")])).toMatchObject({ kind: "oscillating_patch" });
    // Restoring a patch is a loop only when it fails the same way it did before.
    expect(detectRepairStagnation([fail("d1", "x"), fail("d2", "y"), fail("d1", "z")])).toBeUndefined();
  });

  it("detects the same failure three times despite different patches", () => {
    expect(detectRepairStagnation([fail("d1"), fail("d2")])).toBeUndefined();
    const diag = detectRepairStagnation([fail("d1"), fail("d2"), fail("d3")]);
    expect(diag).toMatchObject({ kind: "repeated_test_failure" });
    expect(diag!.evidence.join(" ")).toContain("attempts 0-2");
  });

  it("does not flag progress: a changing failure or a different failing check", () => {
    expect(detectRepairStagnation([fail("d1", "a"), fail("d2", "b"), fail("d3", "c")])).toBeUndefined();
    expect(detectRepairStagnation([fail("d1"), fail("d2"), { diffSha256: "d3", outcome: "differential", signature: "sig-a" }])).toBeUndefined();
  });
});

const round = (r: number, over: Partial<ReviewRoundSnapshot> = {}): ReviewRoundSnapshot => ({ round: r, verdict: "revise", diffSha256: `d${r}`, groundKeys: [], openProblems: 5 - r, ...over });

describe("detectReviewStagnation", () => {
  it("ignores approvals and the first round", () => {
    expect(detectReviewStagnation([round(1)])).toBeUndefined();
    expect(detectReviewStagnation([round(1), round(2, { verdict: "approve", diffSha256: "d1" })])).toBeUndefined();
  });

  it("detects a revision that did not change the patch", () => {
    expect(detectReviewStagnation([round(1), round(2, { diffSha256: "d1" })])).toMatchObject({ kind: "unchanged_patch", phase: "review" });
  });

  it("detects a revision that restored an earlier patch", () => {
    expect(detectReviewStagnation([round(1), round(2), round(3, { diffSha256: "d1" })])).toMatchObject({ kind: "oscillating_patch" });
  });

  it("detects a substantiated finding that survived two revisions", () => {
    const k = "repro:grep -qx 42 value.txt";
    expect(detectReviewStagnation([round(1, { groundKeys: [k] }), round(2, { groundKeys: [k] })])).toBeUndefined();
    expect(detectReviewStagnation([round(1, { groundKeys: [k] }), round(2, { groundKeys: [k, "x"] }), round(3, { groundKeys: [k] })])).toMatchObject({ kind: "repeated_findings" });
  });

  it("detects rounds whose open problems never decrease, but not converging ones", () => {
    expect(detectReviewStagnation([round(1, { openProblems: 3 }), round(2, { openProblems: 3 }), round(3, { openProblems: 4 })])).toMatchObject({ kind: "no_progress" });
    expect(detectReviewStagnation([round(1, { openProblems: 3 }), round(2, { openProblems: 3 }), round(3, { openProblems: 2 })])).toBeUndefined();
    expect(detectReviewStagnation([round(1, { openProblems: 3 }), round(2, { openProblems: 2 }), round(3, { openProblems: 3 })])).toBeUndefined();
  });
});

describe("detectReviewStagnation trend checks", () => {
  it("leaves repeated findings and flat trends to the existing redesign round until it has been tried", () => {
    const k = "repro:x";
    const repeated = [round(1, { groundKeys: [k] }), round(2, { groundKeys: [k] }), round(3, { groundKeys: [k] })];
    const flat = [round(1, { openProblems: 3 }), round(2, { openProblems: 3 }), round(3, { openProblems: 3 })];
    expect(detectReviewStagnation(repeated, { trend: false })).toBeUndefined();
    expect(detectReviewStagnation(flat, { trend: false })).toBeUndefined();
    expect(detectReviewStagnation([round(1), round(2, { diffSha256: "d1" })], { trend: false })).toMatchObject({ kind: "unchanged_patch" });
  });
});

const confirmed = (over: Record<string, unknown> = {}) => ({ id: "R1-F1", severity: "major", kind: "reproducible", criteria: [1], file: "a.py", summary: "s", reproduction: "npm test", escalate: false, problems: [], validation: { status: "confirmed", command: "npm test", exitCode: 1, outputTail: "FAIL test_add" }, ...over }) as never;

describe("findingKey", () => {
  it("identifies a confirmed reproduction by command, file and what it showed, so a generic command does not merge different defects", () => {
    expect(findingKey(confirmed({ reproduction: "npm  test", summary: "a" }))).toBe(findingKey(confirmed({ summary: "b" })));
    expect(findingKey(confirmed())).not.toBe(findingKey(confirmed({ validation: { status: "confirmed", command: "npm test", exitCode: 1, outputTail: "FAIL test_sub" } })));
    expect(findingKey(confirmed())).not.toBe(findingKey(confirmed({ file: "b.py" })));
  });

  it("never counts a reproduction the controller did not confirm, and keys judgments by file and summary", () => {
    expect(findingKey(confirmed({ validation: { status: "unverified", command: "npm test" } }))).toBeUndefined();
    expect(findingKey(confirmed({ validation: { status: "not_reproduced", command: "npm test", exitCode: 0 } }))).toBeUndefined();
    const judgment = (file: string, summary: string) => confirmed({ kind: "judgment", reproduction: undefined, validation: { status: "judgment" }, file, summary });
    expect(findingKey(judgment("A.py", "Wrong  sum"))).toBe(findingKey(judgment("a.py", "wrong sum")));
  });
});
