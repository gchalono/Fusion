/**
 * FNXC:AutonomousRunSpecCheck 2026-12-25-20:58:
 * LV10-1 / RC3 (DealSpec#23 8061347139, live run 51752158510): a reviewer expectation that no task text states was reproduced by the controller, routed to the coder and applied, and the "fix" broke an explicit requirement.
 * Three questions are kept apart: does the behavior reproduce (the controller re-runs it), does it violate an authoritative requirement, and would the correction keep the specification satisfied.
 * A confirmed finding whose expectation quotes no task text is therefore checked by the existing single binding adjudication before any coder turn: upheld findings are corrected, dismissed ones are retired and never coded, unresolved ones are withheld and the run abstains.
 * Real pipeline runs with scripted sessions on a generic value task (no evaluation application); the adjudicator is the reviewer role answering "Dispute adjudication.".
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { coderDisputes, type DisputeRecord } from "../disputes.js";
import { unverifiedDeliveryEligibility } from "../run-status.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const CRITERIA = 2 + STANDARD_CRITERIA.length;
const CRITERION = "value.txt contains exactly 42";
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const plan = (verify: string) => json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: [CRITERION], verifyCommand: verify, installCommand: null, differential: null });
const criteria = (unmet: number[]) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const revise = (...findings: unknown[]) => json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1]), issues: [], findings });
const approve = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [] });
const approveAfterDismissal = json({ verdict: "approve", summary: "Correct.", criteria: criteria([]), issues: [], findings: [],
  reversals: [{ criterion: 1, evidence: "Adjudication D1 dismissed R1-F1 as not required by the task; cat value.txt prints exactly 42, which is what criterion 1 requires." }] });
const ruling = (decision: string, basis: string | undefined = CRITERION, finding = "R1-F1") => json({ rulings: [{ finding, decision, ...(basis ? { basis } : {}), rationale: "decided against the task text" }] });
const DONE = "Done.\nSTATUS: DONE";

/** Reproducible on the correct candidate (it prints 42, not words), but its expectation contradicts the explicit requirement "exactly 42"; it quotes no task text. */
const UNSUPPORTED = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt must spell the number as forty-two",
  expected: "forty-two", actual: "42", reproduction: "grep -qx forty-two value.txt", acceptance: "value.txt contains forty-two" };
/** A genuine defect in the reviewer's own words (no verbatim quote): text after 42 violates "exactly 42". */
const REAL = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt has text after 42",
  expected: "42", actual: "42 extra", reproduction: "grep -qx 42 value.txt", acceptance: "nothing follows the number" };

type Script = { coder?: string[]; values?: string[]; reviews: string[]; rulings?: string[]; verify?: string };

async function run(script: Script) {
  const fx = valueFixture({ criteria: [CRITERION], bare: false });
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const adjudications: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const verify = script.verify ?? "grep -qx 42 value.txt";
  const values = script.values ?? ["42"];
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-spec-check-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: verify,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: plan(verify), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          writeFileSync(join(options.cwd, "value.txt"), `${values[Math.min(turn, values.length - 1)]}\n`);
          return { text: script.coder?.[Math.min(turn, script.coder.length - 1)] ?? DONE, stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (text.startsWith("Dispute adjudication.")) {
          const turn = adjudications.push(text) - 1;
          return { text: script.rulings?.[turn] ?? ruling("unresolved", undefined), stopReason: "stop", toolCalls: 0, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        return { text: script.reviews[turn] ?? approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    } as unknown as RoleAgent),
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
  return { state, saved, coderPrompts, reviewerPrompts, adjudications, events };
}
const has = (events: Array<{ type: string }>, type: string) => events.some((e) => e.type === type);

describe("a reproducible finding is not a specification violation by itself (LV10-1)", () => {
  it("checks a reproducible but specification-invalid finding before any coder turn; the dismissal retires it and the compliant candidate is never changed", async () => {
    const { state, coderPrompts, reviewerPrompts, adjudications, events } = await run({ reviews: [revise(UNSUPPORTED), approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(state.reviews[0]!.findings![0]).toMatchObject({ validation: { status: "confirmed" }, normative: "unestablished" });
    expect(has(events, "spec-check-requested")).toBe(true);
    expect(adjudications).toHaveLength(1);
    for (const part of ["Controller specification check", VALUE_TASK, CRITERION, "Reviewer expects: forty-two", "contradict any other stated requirement"]) expect(adjudications[0]).toContain(part);
    // No corrective coding: the only coder turn is the original implementation, and no coder prompt carries the expectation.
    expect(coderPrompts).toHaveLength(1);
    expect(coderPrompts.some((p) => p.includes("forty-two"))).toBe(false);
    // Bounded: one review, one adjudication, one fresh review; no extra reviewer turn.
    expect(reviewerPrompts).toHaveLength(2);
    expect(state.disputes).toEqual([expect.objectContaining({ id: "D1", origin: "controller", status: "settled", rulings: [expect.objectContaining({ findingId: "R1-F1", decision: "dismiss", basis: CRITERION })] })]);
    expect(state.outcome).toBe("success");
  });

  it("a later re-raise of the dismissed expectation is retired without a second check and never reaches the coder (no regression of compliant behavior)", async () => {
    const restated = { ...UNSUPPORTED, id: "F7", summary: "the number should be written out in words" };
    const { coderPrompts, adjudications, events } = await run({ reviews: [revise(UNSUPPORTED), revise(restated), approveAfterDismissal, approveAfterDismissal], rulings: [ruling("dismiss")] });
    expect(adjudications).toHaveLength(1);
    expect(has(events, "finding-retired")).toBe(true);
    expect(coderPrompts.some((p) => p.includes("forty-two") || p.includes("written out in words"))).toBe(false);
  });

  it("a genuine reproducible defect stays actionable: the check upholds it, the coder corrects it with its specification basis, and the corrected candidate is approved", async () => {
    const { state, coderPrompts, adjudications } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42"], reviews: [revise(REAL), approve], rulings: [ruling("uphold")] });
    expect(adjudications).toHaveLength(1);
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value.txt has text after 42");
    expect(coderPrompts[1]).toContain(`R1-F1 rests on "${CRITERION}"`);
    expect(state.outcome).toBe("success");
  });

  it("control: a genuine defect that quotes the requirement verbatim is routed at once, with no adjudication and no added model call", async () => {
    const { state, coderPrompts, adjudications, events } = await run({ verify: "grep -q 42 value.txt", values: ["42 extra", "42"], reviews: [revise({ ...REAL, basis: CRITERION }), approve] });
    expect(adjudications).toHaveLength(0);
    expect(has(events, "spec-check-requested")).toBe(false);
    expect(coderPrompts[1]).toContain("value.txt has text after 42");
    expect(state.outcome).toBe("success");
  });

  it("an ambiguous reading (unresolved ruling) is withheld from the coder and the run abstains: nothing approved, the finding disclosed, and the candidate still eligible for an unverified draft", async () => {
    const { state, saved, coderPrompts, events } = await run({ reviews: [revise(UNSUPPORTED)], rulings: [ruling("unresolved", undefined)] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(1);
    expect(events.find((e) => e.type === "review-escalated")?.message).toContain("specification check unresolved");
    expect(saved.status!.review).toBe("disputed");
    expect(saved.status!.outstanding).toEqual(expect.arrayContaining([expect.stringMatching(/^open finding R1-F1 \(major, reproduced by the controller/), "dispute D1: R1-F1 unresolved (needs an operator decision)"]));
    expect(unverifiedDeliveryEligibility(saved)).toMatchObject({ eligible: true });
  });

  it("fails closed: an uphold or dismissal without a verbatim specification basis counts as unresolved, and nothing is coded or approved", async () => {
    const { state, coderPrompts } = await run({ reviews: [revise(UNSUPPORTED)], rulings: [ruling("dismiss", "the task obviously means digits")] });
    expect(state.outcome).toBe("review_escalated");
    expect(coderPrompts).toHaveLength(1);
    expect(state.disputes?.[0]?.rulings?.[0]?.decision).toBe("unresolved");
  });

  it("a specification check never consumes the coder's dispute budget", () => {
    const record = (id: string, origin?: "controller") => ({ id, round: 1, findings: [], objection: "", specQuote: "", evidence: [], status: "settled", at: "", ...(origin ? { origin } : {}) }) as DisputeRecord;
    expect(coderDisputes([record("D1", "controller"), record("D2"), record("D3", "controller")]).map((d) => d.id)).toEqual(["D2"]);
  });
});
