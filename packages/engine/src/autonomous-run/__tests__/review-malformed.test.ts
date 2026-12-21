/**
 * FNXC:AutonomousRunReview 2026-12-21-11:01:
 * Audit finding "malformed or contradictory reviewer responses", reproduced: an approval that listed issues was approved, a criterion reported both met and unmet counted as met, several disagreeing verdict blocks were decided by the last one, and an answer without JSON became a revision the coder could not act on.
 * A malformed verdict is never an approval and never reaches the coder; the same reviewer is asked once to restate a structured answer, and an answer without JSON (possibly a refusal) is escalated without being re-requested.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { parseReview, STANDARD_CRITERIA } from "../prompts.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const CRITERIA = ["value.txt contains 42", ...STANDARD_CRITERIA];
const met = (unmet: number[] = []) => CRITERIA.map((_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "e" }));
const approve = (extra: Record<string, unknown> = {}) => json({ verdict: "approve", summary: "ok", criteria: met(), findings: [], ...extra });

describe("parseReview: unusable verdicts are never approvals", () => {
  it("accepts a well-formed approval", () => {
    const v = parseReview(approve(), CRITERIA);
    expect(v.verdict).toBe("approve");
    expect(v.malformed).toBeUndefined();
  });

  it.each([
    ["an approval that lists issues", approve({ issues: ["the parser drops negative numbers"] }), /"approve" but it lists 1 issue/],
    ["a legacy approval that lists issues", json({ verdict: "approve", summary: "ok", criteria: met(), issues: ["x"] }), /lists 1 issue/],
    ["a criterion reported met and unmet", json({ verdict: "approve", summary: "ok", criteria: [...met(), { id: 1, met: false, evidence: "wrong" }], findings: [] }), /criterion 1 is reported both met and unmet/],
    ["a later unmet duplicate listed first", json({ verdict: "approve", summary: "ok", criteria: [{ id: 1, met: false, evidence: "wrong" }, ...met()], findings: [] }), /criterion 1/],
    ["disagreeing verdict blocks (approve last)", `${json({ verdict: "revise", summary: "bad", criteria: met([1]), findings: [] })}\nOn reflection:\n${approve()}`, /several verdict blocks that disagree/],
    ["disagreeing verdict blocks (approve first)", `${approve()}\n${json({ verdict: "revise", summary: "bad", criteria: met([1]), findings: [] })}`, /several verdict blocks/],
    ["an unknown verdict word", json({ verdict: "lgtm", summary: "ok", criteria: met(), findings: [] }), /"verdict" is "lgtm"/],
    ["a missing verdict", json({ summary: "ok", criteria: met(), findings: [] }), /"verdict" is missing/],
    ["an approval with an unmet criterion", json({ verdict: "approve", summary: "ok", criteria: met([1]), findings: [] }), /"approve" but criteria 1 are unmet or not assessed/],
    ["an approval that skips a criterion", json({ verdict: "approve", summary: "ok", criteria: met().slice(1), findings: [] }), /"approve" but criteria 1 are not assessed/],
    ["an approval with a blocking finding", approve({ findings: [{ severity: "major", kind: "judgment", criteria: [1], summary: "s", evidence: "e" }] }), /reports 1 blocking finding/],
  ])("rejects %s", (_name, text, problem) => {
    const v = parseReview(text, CRITERIA);
    expect(v.verdict).toBe("revise");
    expect(v.malformed?.join("\n")).toMatch(problem);
    expect(v.noVerdictJson).toBeUndefined();
  });

  it.each([
    { findings: [null, "bad"] },
    { findings: { severity: "critical", summary: "broken" } },
    { findings: null },
    { criteria: [{ ...met()[0], evidence: "" }, ...met().slice(1)] },
    { criteria: [...met(), { id: 99, met: true, evidence: "unscoped" }] },
  ])("rejects malformed approval data %j", (extra) => {
    expect(parseReview(approve(extra), CRITERIA).verdict).toBe("revise");
  });

  it("merges a duplicated criterion fail-closed", () => {
    const v = parseReview(json({ verdict: "revise", summary: "s", criteria: [...met(), { id: 1, met: false }], findings: [] }), CRITERIA);
    expect(v.criteria.filter((c) => c.id === 1)).toEqual([expect.objectContaining({ id: 1, met: false })]);
  });

  it("accepts an approval with only minor (advisory) findings", () => {
    const v = parseReview(approve({ findings: [{ severity: "minor", kind: "judgment", criteria: [], summary: "naming", file: "value.txt", acceptance: "clear name", evidence: "e" }] }), CRITERIA);
    expect(v.verdict).toBe("approve");
    expect(v.malformed).toBeUndefined();
  });

  it("rejects duplicate criterion IDs but keeps consistent verdict duplicates and agreeing repeated blocks usable", () => {
    expect(parseReview(json({ verdict: "approve", summary: "ok", criteria: [...met(), { id: 1, met: true, evidence: "duplicate" }], findings: [] }), CRITERIA).verdict).toBe("revise");
    expect(parseReview(`${approve()}\n${approve()}`, CRITERIA).verdict).toBe("approve");
  });

  it("marks an answer without any JSON as not re-requestable", () => {
    const v = parseReview("I can't help with reviewing this.", CRITERIA);
    expect(v).toMatchObject({ verdict: "revise", noVerdictJson: true });
  });
});

async function run(reviews: string[], plannerError?: string) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const events: string[] = [];
  let plannerCalls = 0;
  const fx = valueFixture({ criteria: [CRITERIA[0]!] });
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-malformed-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner" && ++plannerCalls) return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: [CRITERIA[0]], verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0, ...(plannerError ? { error: plannerError } : {}) };
        if (options.role === "coder") {
          coderPrompts.push(text);
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        return { text: reviews[turn] ?? approve(), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, events, plannerCalls: () => plannerCalls };
}

describe("pipeline: malformed reviewer answers", () => {
  it("asks the same reviewer once to restate a contradictory approval, and uses the restated verdict", async () => {
    const r = await run([approve({ issues: ["minor: rename x"] }), approve()]);
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts).toHaveLength(2);
    expect(r.reviewerPrompts[1]).toContain("could not be used as a verdict");
    expect(r.reviewerPrompts[1]).toContain("lists 1 issue");
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.events.filter((e) => e.startsWith("review-malformed:"))).toHaveLength(1);
  });

  it("escalates a second unusable answer to the operator: never approved, never sent to the coder", async () => {
    const contradictory = json({ verdict: "approve", summary: "ok", criteria: [...met(), { id: 1, met: false }], findings: [] });
    const r = await run([contradictory, contradictory]);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.state.approval).toBeUndefined();
    expect(r.reviewerPrompts).toHaveLength(2);
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.state.reviews.at(-1)).toMatchObject({ verdict: "revise", escalation: expect.stringContaining("after one format repair request") });
  });

  it("escalates an answer without JSON at once and never re-requests it", async () => {
    const r = await run(["I can't help with reviewing this change."]);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.reviewerPrompts).toHaveLength(1);
    expect(r.coderPrompts).toHaveLength(1);
    expect(r.state.reviews.at(-1)?.escalation).toContain("contains no JSON, so it was not re-requested");
  });
});


it("does not act on a syntactically valid plan from a failed planner turn", async () => {
  const r = await run([], "planner exceeded tool limit");
  // DIAGNOSIS S3: the refusal must come from the failed planner turn itself, not from an earlier preparation refusal that never reached planning.
  expect(r.plannerCalls()).toBe(1);
  expect(r.state.failureReason).toBe("planner model error: planner exceeded tool limit");
  expect(r.state.completedPhases).toContain("preparing");
  expect(r.state.completedPhases).not.toContain("planning");
  expect(r.state.outcome).toBe("failed");
  expect(r.state.plan).toBeUndefined();
  expect(r.coderPrompts).toHaveLength(0);
  expect(r.reviewerPrompts).toHaveLength(0);
});
