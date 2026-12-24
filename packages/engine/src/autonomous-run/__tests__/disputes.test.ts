/**
 * FNXC:AutonomousRunDispute 2026-12-24-10:40:
 * Unit coverage of the dispute contract (disputes.ts): mechanical claim validation, settlement identity across relabelling, and fail-closed ruling parsing.
 */
import { describe, expect, it } from "vitest";
import type { ReviewFinding } from "../findings.js";
import { checkClaim, freezeFinding, parseDisputeClaim, parseRulings, quotesSpecification, settledRuling, type DisputeRecord } from "../disputes.js";

const SPEC = ["Make value.txt contain 42.", "value.txt contains exactly 42"];
const finding = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({
  id: "R1-F1", reviewerId: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", summary: "value.txt must contain 43",
  expected: "43", actual: "42", reproduction: "grep -qx 43 value.txt", acceptance: "contains 43", escalate: false, problems: [],
  validation: { status: "confirmed", command: "grep -qx 43 value.txt", exitCode: 1, outputTail: "" } as ReviewFinding["validation"], ...over,
});
const claim = (over: Record<string, unknown> = {}) => "```json\n" + JSON.stringify({ dispute: { findings: ["F1"], objection: "43 contradicts the task", specQuote: "value.txt contains exactly 42", evidence: ["cat value.txt -> 42"], ...over } }) + "\n```\nSTATUS: BLOCKED: disputed";
const settled = (decision: "uphold" | "dismiss" | "unresolved", f = finding()): DisputeRecord => ({
  id: "D1", round: 1, findings: [freezeFinding(f)], objection: "x", specQuote: SPEC[1]!, evidence: [], status: "settled", at: "t",
  rulings: [{ findingId: f.id, decision, basis: SPEC[1] }],
});

describe("dispute claims", () => {
  it("parses a structured dispute and validates it mechanically against the round and the specification", () => {
    const parsed = parseDisputeClaim(claim())!;
    expect(parsed).toMatchObject({ findings: ["F1"], specQuote: "value.txt contains exactly 42" });
    expect(checkClaim(parsed, [finding()], SPEC, [])).toMatchObject({ ok: true });
    expect(parseDisputeClaim("STATUS: BLOCKED: no network")).toBeUndefined();
  });

  it("refuses unknown findings, a missing objection, refuted or minor findings, and quotes that are not specification text", () => {
    const f = finding();
    expect(checkClaim(parseDisputeClaim(claim({ findings: ["F7"] }))!, [f], SPEC, [])).toMatchObject({ ok: false });
    expect(checkClaim(parseDisputeClaim(claim({ objection: "" }))!, [f], SPEC, [])).toMatchObject({ ok: false, reason: expect.stringContaining("objection") });
    expect(checkClaim(parseDisputeClaim(claim())!, [finding({ severity: "minor" })], SPEC, [])).toMatchObject({ ok: false });
    expect(checkClaim(parseDisputeClaim(claim({ specQuote: "value.txt must never change" }))!, [f], SPEC, [])).toMatchObject({ ok: false, reason: expect.stringContaining("verbatim") });
    expect(quotesSpecification("42", SPEC)).toBe(false);
    expect(quotesSpecification("  VALUE.TXT   contains exactly 42. ", SPEC)).toBe(true);
  });

  it("settlement identity survives reviewer sessions: the engine's random probe and validation directories do not make a dismissed finding new (R-A1)", () => {
    // The live run's shape: the same claim from two reviewer sessions, each under its own fusion-review-* probe directory, re-run by the controller in its own fusion-finding-* copy; the expected text is restated differently, so only the reproduction key can match.
    const session = (probe: string, copy: string, expected: string) => finding({ id: "R2-F1", reviewerId: "F4", expected, reproduction: `cd /tmp/fusion-review-${probe}/work && grep -qx 43 value.txt`,
      validation: { status: "confirmed", command: `cd /tmp/fusion-review-${probe}/work && grep -qx 43 value.txt`, exitCode: 1, outputTail: `grep: /tmp/fusion-finding-${copy}/work/value.txt: mismatch` } as ReviewFinding["validation"] });
    const first = session("OZaRwD", "a1B2c3", "43");
    const record = settled("dismiss", first);
    expect(settledRuling([record], session("3Z3mEx", "Zz9Yy8", "forty-three"))?.ruling.decision).toBe("dismiss");
    // A different command body is a different check: it is not matched by path canonicalization alone.
    const other = finding({ id: "R2-F2", expected: "forty-three", reproduction: "cd /tmp/fusion-review-3Z3mEx/work && test \"$(cat value.txt)\" = 43",
      validation: { status: "confirmed", command: "x", exitCode: 1, outputTail: "" } as ReviewFinding["validation"] });
    expect(settledRuling([record], other)).toBeUndefined();
  });

  it("a settled finding cannot be disputed again under a new label or new wording, but a different check is not mechanically the same claim", () => {
    const record = settled("uphold");
    // Same check (reproduction, file, failure); new controller id, reviewer label, summary and expected wording: the same claim.
    const relabelled = finding({ id: "R3-F2", reviewerId: "F9", summary: "should be forty-three", expected: "forty-three" });
    expect(settledRuling([record], relabelled)?.ruling.decision).toBe("uphold");
    expect(checkClaim(parseDisputeClaim(claim({ findings: ["F9"] }))!, [relabelled], SPEC, [record])).toMatchObject({ ok: false, settled: true });
    // A different command body cannot be proven equivalent mechanically: it is left to the coder and, if disputed, to the adjudication with precedent.
    expect(settledRuling([record], finding({ reproduction: "test $(cat value.txt) = 43", validation: { status: "confirmed", command: "test $(cat value.txt) = 43", exitCode: 1, outputTail: "" } as ReviewFinding["validation"] }))).toBeUndefined();
    // A different expectation is a different finding.
    expect(settledRuling([record], finding({ expected: "44", reproduction: "grep -qx 44 value.txt", validation: { status: "confirmed", command: "grep -qx 44 value.txt", exitCode: 1, outputTail: "x" } as ReviewFinding["validation"] }))).toBeUndefined();
    // A pending dispute is not a settlement.
    expect(settledRuling([{ ...record, status: "pending", rulings: undefined }], finding())).toBeUndefined();
  });

  it("a dismissal does not immunize a different defect on the same file that happens to state the same generic expectation (round 6 audit)", () => {
    const generic = { expected: "exit status 0", actual: "exit status 1", file: "value.txt" };
    const dismissed = settled("dismiss", finding({ ...generic, summary: "value.txt must not end with a newline", reproduction: "test $(wc -c < value.txt) -eq 2",
      validation: { status: "confirmed", command: "test $(wc -c < value.txt) -eq 2", exitCode: 1, outputTail: "" } as ReviewFinding["validation"] }));
    const crash = finding({ id: "R2-F1", ...generic, summary: "value.txt has text after 42", reproduction: "grep -qx 42 value.txt",
      validation: { status: "confirmed", command: "grep -qx 42 value.txt", exitCode: 1, outputTail: "" } as ReviewFinding["validation"] });
    expect(settledRuling([dismissed], crash)).toBeUndefined();
    // The same check failing the same way is still the settled claim.
    expect(settledRuling([dismissed], finding({ id: "R2-F3", ...generic, summary: "trailing newline present", reproduction: "test $(wc -c < value.txt) -eq 2",
      validation: { status: "confirmed", command: "test $(wc -c < value.txt) -eq 2", exitCode: 1, outputTail: "" } as ReviewFinding["validation"] }))?.ruling.decision).toBe("dismiss");
  });

  it("the same check failing differently after a behavior change is reviewed again, and an unconfirmed reproduction is keyed by its command", () => {
    const dismissed = settled("dismiss");
    const changedBehavior = finding({ id: "R4-F1", validation: { status: "confirmed", command: "grep -qx 43 value.txt", exitCode: 2, outputTail: "grep: value.txt: No such file or directory" } as ReviewFinding["validation"] });
    expect(settledRuling([dismissed], changedBehavior)).toBeUndefined();
    const staticFinding = (reproduction: string) => finding({ reproduction, validation: { status: "unverified", command: reproduction } as ReviewFinding["validation"] });
    const unverified = settled("dismiss", staticFinding("grep -qx 43 value.txt"));
    expect(settledRuling([unverified], staticFinding("GREP   -qx 43 value.txt"))?.ruling.decision).toBe("dismiss");
    expect(settledRuling([unverified], staticFinding("grep -qx 44 value.txt"))).toBeUndefined();
  });
});

describe("rulings", () => {
  const dispute: DisputeRecord = { ...settled("dismiss"), status: "pending", rulings: undefined };
  const answer = (rulings: unknown) => "```json\n" + JSON.stringify({ rulings }) + "\n```";

  it("accepts uphold and dismiss only with a verbatim specification basis; everything else fails closed to unresolved", () => {
    expect(parseRulings(answer([{ finding: "R1-F1", decision: "dismiss", basis: SPEC[1] }]), dispute, SPEC)[0]).toMatchObject({ decision: "dismiss" });
    expect(parseRulings(answer([{ finding: "F1", decision: "uphold", basis: SPEC[0] }]), dispute, SPEC)[0]).toMatchObject({ decision: "uphold" });
    expect(parseRulings(answer([{ finding: "R1-F1", decision: "dismiss", basis: "I think so" }]), dispute, SPEC)[0]).toMatchObject({ decision: "unresolved" });
    expect(parseRulings(answer([{ finding: "R1-F1", decision: "approve", basis: SPEC[1] }]), dispute, SPEC)[0]).toMatchObject({ decision: "unresolved" });
    expect(parseRulings(answer([]), dispute, SPEC)[0]).toMatchObject({ decision: "unresolved" });
    expect(parseRulings("no json at all", dispute, SPEC)[0]).toMatchObject({ decision: "unresolved" });
    expect(parseRulings(answer([{ finding: "R1-F1", decision: "unresolved" }]), dispute, SPEC)[0]).toMatchObject({ decision: "unresolved" });
  });
});
