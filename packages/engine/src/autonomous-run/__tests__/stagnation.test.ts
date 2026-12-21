import { describe, expect, it } from "vitest";
import { detectRepairStagnation, detectReviewStagnation, failureMeasurement, failureSignature, findingKey, type RepairAttempt, type ReviewRoundSnapshot } from "../stagnation.js";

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

describe("measured values in failures (Codex acceptance: measured improvement is progress)", () => {
  const latency = (x: number, noise = "") => `FAIL perf.test.ts > latency\nexpected latency 100 ms, actual latency ${x} ms\n${noise}`;
  const measuredAttempts = (outputs: string[], diffs = outputs.map((_, i) => `d${i}`)): RepairAttempt[] =>
    outputs.map((out, i) => ({ diffSha256: diffs[i]!, outcome: "tests", signature: failureSignature(out, 1, false), measurement: failureMeasurement(out, 1, false) }));
  const noise = (i: number) => `Test Files 1 failed (1)\nDuration ${i + 1}.${i}2s at 2026-12-21T09:0${i}:01Z obj 0x7f3${i} /tmp/run-${i}/x pid=${100 + i}`;

  it("keeps measured values on assertion lines in the signature (Codex counterexample)", () => {
    const sigs = [500, 200, 150].map((x) => failureSignature(`expected latency 100 ms, actual latency ${x} ms`, 1, false));
    expect(new Set(sigs).size).toBe(3);
    expect(failureSignature("AssertionError: expected 500 to be below 100", 1, false)).not.toBe(failureSignature("AssertionError: expected 200 to be below 100", 1, false));
    expect(failureSignature("assert 500 <= 100", 1, false)).not.toBe(failureSignature("assert 200 <= 100", 1, false));
  });

  it("still ignores the run's own durations, timestamps, addresses, temp paths and pids", () => {
    expect(failureSignature(latency(500, noise(0)), 1, false)).toBe(failureSignature(latency(500, noise(3)), 1, false));
  });

  it("measures the expected/actual distance and keeps the shape when only the values change", () => {
    const a = failureMeasurement(latency(500, noise(0)), 1, false)!;
    const b = failureMeasurement(latency(150, noise(2)), 1, false)!;
    expect(a.distance).toBe(400);
    expect(b.distance).toBe(50);
    expect(a.shape).toBe(b.shape);
    expect(failureMeasurement("FAILED test_add - assertion failed", 1, false)).toBeUndefined();
    expect(failureMeasurement("1 failed in 0.12s", 1, false)).toBeUndefined();
  });

  it("does not stop a repair loop whose measured value improves (500 -> 200 -> 150 against 100)", () => {
    expect(detectRepairStagnation(measuredAttempts([500, 200, 150].map((x, i) => latency(x, noise(i)))))).toBeUndefined();
    // Codex's exact form: signatures only, no measurement recorded.
    const sigOnly = [500, 200, 150].map((x, i) => ({ diffSha256: `d${i}`, outcome: "tests" as const, signature: failureSignature(`expected latency 100 ms, actual latency ${x} ms`, 1, false) }));
    expect(detectRepairStagnation(sigOnly)?.kind).not.toBe("repeated_test_failure");
    // An improvement after a flat step is still progress: the latest value is the best so far.
    expect(detectRepairStagnation(measuredAttempts([500, 500, 200].map((x, i) => latency(x, noise(i)))))).toBeUndefined();
  });

  it("stops when the identical failure repeats with only noise changing", () => {
    expect(detectRepairStagnation(measuredAttempts([0, 1, 2].map((i) => latency(500, noise(i)))))).toMatchObject({ kind: "repeated_test_failure" });
  });

  it("stops when the measured value oscillates, worsens or stays flat after an improvement", () => {
    for (const values of [[500, 200, 500], [150, 200, 500], [500, 200, 200], [200, 150, 180], [150, 600, 400]]) {
      const diag = detectRepairStagnation(measuredAttempts(values.map((x, i) => latency(x, noise(i)))));
      expect(diag, values.join(" -> ")).toMatchObject({ kind: "no_progress", phase: "repair" });
      expect(diag!.evidence.join(" ")).toContain("distance");
    }
  });

  it("without a named target, treats consistent movement as progress and an oscillation as a loop", () => {
    const chai = (x: number) => `AssertionError: expected ${x} to be below 100`;
    expect(detectRepairStagnation(measuredAttempts([500, 200, 150].map(chai)))).toBeUndefined();
    expect(detectRepairStagnation(measuredAttempts([500, 200, 400].map(chai)))).toMatchObject({ kind: "no_progress" });
  });

  it("needs the same check: a different failing assertion is progress, not a measured stall", () => {
    const outputs = [latency(500), "expected throughput 10 ops, actual throughput 3 ops", latency(600)];
    expect(detectRepairStagnation(measuredAttempts(outputs))).toBeUndefined();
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


it("uses complete scientific notation for measured progress", () => {
  const attempts: RepairAttempt[] = ["9e-3", "1e-3", "5e-4"].map((x, i) => {
    const output = `expected 0.0001 actual ${x}`;
    return { diffSha256: String(i), outcome: "tests", signature: failureSignature(output, 1, false), measurement: failureMeasurement(output, 1, false) };
  });
  expect(attempts[0]?.measurement?.distance).toBeCloseTo(0.0089, 12);
  expect(attempts[2]?.measurement?.distance).toBeCloseTo(0.0004, 12);
  expect(detectRepairStagnation(attempts)).toBeUndefined();
  expect(failureMeasurement("expected 1e999 actual 2", 1, false)).toBeUndefined();
  expect(failureMeasurement("expected 1 actual 1e999", 1, false)).toBeUndefined();
  expect(failureMeasurement("expected 1 actual 1e-999", 1, false)).toBeUndefined();
  expect(failureMeasurement("expected 0e-999 actual 0", 1, false)?.values).toEqual([0, 0]);

  const invalid: RepairAttempt[] = [0, 1, 2].map((i) => {
    const output = "expected 1 actual 1e999";
    return { diffSha256: `invalid-${i}`, outcome: "tests", signature: failureSignature(output, 1, false), measurement: failureMeasurement(output, 1, false) };
  });
  expect(detectRepairStagnation(invalid)).toMatchObject({ kind: "repeated_test_failure" });
});
