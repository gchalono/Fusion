/**
 * FNXC:AutonomousRunReviewFindings 2026-12-21-09:14:
 * Real pipeline runs with scripted planner, coder and reviewer sessions (no model, no network): the controller must validate reproducible findings itself before forwarding them, give the reviewer one re-check for refuted or incomplete findings, and end with review_escalated instead of approving or looping when a rejection has no substantiated grounds.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { renderReport } from "../report.js";

const CRITERIA = 1 + STANDARD_CRITERIA.length;

function scratchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "fusion-findings-repo-"));
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  writeFileSync(join(dir, "value.txt"), "1\n");
  run("add", "-A");
  run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return dir;
}

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const PLAN = json({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: null, installCommand: null, differential: null });
const allMet = (unmet: number[] = []) => Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const finding = (over: Record<string, unknown> = {}) => ({
  id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt does not contain 42",
  expected: "42", actual: "something else", reproduction: "grep -qx 42 value.txt", acceptance: "value.txt contains exactly 42", ...over,
});
const verdict = (v: "approve" | "revise", findings: unknown[] | undefined, unmet: number[] = v === "revise" ? [1] : [], issues: string[] = []) =>
  json({ verdict: v, summary: v === "approve" ? "Correct." : "Wrong value.", criteria: allMet(unmet), issues, ...(findings ? { findings } : {}) });

/** Coder writes `values[i]` on its i-th turn; the reviewer answers with `reviews[j]` on its j-th prompt (re-checks included). */
async function run(script: { values: string[]; reviews: string[] }) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const workspaceDuringCoding: string[] = [];
  const events: string[] = [];
  const result = await runAutonomousTask({
    repo: scratchRepo(),
    task: "Make value.txt contain 42.",
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-findings-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    agentFactory: async (options) => {
      const agent = {
        role: options.role,
        prompt: async (text: string) => {
          if (options.role === "planner") return { text: PLAN, stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "coder") {
            const turn = coderPrompts.push(text) - 1;
            workspaceDuringCoding.push(readFileSync(join(options.cwd, "value.txt"), "utf8"));
            writeFileSync(join(options.cwd, "value.txt"), `${script.values[Math.min(turn, script.values.length - 1)]}\n`);
            return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          const turn = reviewerPrompts.push(text) - 1;
          return { text: script.reviews[turn] ?? verdict("approve", []), stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
      return agent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, coderPrompts, reviewerPrompts, workspaceDuringCoding, events };
}

describe("evidence-backed reviewer findings", () => {
  it("forwards a finding the controller reproduced, with its observed result, then accepts the fix", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", [finding()]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(2);
    expect(coderPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("[R1-F1 major, criteria 1] value.txt:1 value.txt does not contain 42");
    expect(coderPrompts[1]).toContain("confirmed by the controller, exit 1");
    expect(coderPrompts[1]).toContain("Done when: value.txt contains exactly 42");
    expect(state.reviews[0]!.findings![0]).toMatchObject({ id: "R1-F1", validation: { status: "confirmed", exitCode: 1 } });
    expect(state.reviews[0]!.falsePositives ?? []).toEqual([]);
  });

  it("does not act on a finding that does not reproduce: one re-check, the reviewer withdraws it, the false positive is recorded", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [finding()]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
    expect(reviewerPrompts).toHaveLength(2);
    expect(reviewerPrompts[1]).toContain("`grep -qx 42 value.txt` EXITED 0");
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]!.verdict).toBe("approve");
    expect(state.reviews[0]!.recheck).toBe(true);
    expect(state.reviews[0]!.falsePositives!.map((f) => f.id)).toEqual(["R1-F1"]);
    expect(renderReport(state)).toMatch(/false positive/i);
  });

  it("ends review_escalated, not approved and not resumable, when the reviewer insists on refuted findings", async () => {
    const { state, coderPrompts, events } = await run({ values: ["42"], reviews: [verdict("revise", [finding()]), verdict("revise", [finding()])] });
    expect(state.outcome).toBe("review_escalated");
    expect(state.approval).toBeUndefined();
    expect(coderPrompts).toHaveLength(1);
    expect(state.pushed).toBeFalsy();
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(events.some((e) => e.startsWith("review-escalated:"))).toBe(true);
    expect(renderReport(state)).toContain("review_escalated");
  });

  it("escalates a judgment finding the operator must decide instead of sending it to the coder", async () => {
    const judgment = finding({ kind: "judgment", reproduction: undefined, evidence: "Storing the value in plain text conflicts with the deployment policy.", escalate: true });
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["42"], reviews: [verdict("revise", [judgment])] });
    expect(state.outcome).toBe("review_escalated");
    expect(reviewerPrompts).toHaveLength(1);
    expect(coderPrompts).toHaveLength(1);
    expect(state.reviews[0]!.findings![0]).toMatchObject({ kind: "judgment", escalate: true, validation: { status: "not_required" } });
  });

  it("forwards a non-escalated judgment finding to the coder without executing anything", async () => {
    const judgment = finding({ kind: "judgment", reproduction: undefined, evidence: "The value is hard-coded twice." });
    const { state, coderPrompts } = await run({ values: ["42", "42"], reviews: [verdict("revise", [judgment]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts[1]).toContain("Reviewer judgment (not executable): The value is hard-coded twice.");
  });

  it("turns an approval with a confirmed blocking finding into a revision; the reviewer's command never touches the workspace", async () => {
    const tamper = finding({ reproduction: "echo 0 > value.txt; exit 1" });
    const { state, coderPrompts, workspaceDuringCoding } = await run({ values: ["42", "42"], reviews: [verdict("approve", [tamper]), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(state.reviews[0]!.verdict).toBe("revise");
    expect(coderPrompts).toHaveLength(2);
    expect(workspaceDuringCoding[1]).toBe("42\n");
  });

  it("keeps an unmet criterion that no finding explains as grounds after the re-check (fail closed)", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", []), verdict("revise", []), verdict("approve", [])] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts[1]).toContain("Criteria 1 are judged unmet but no finding explains why");
    expect(coderPrompts[1]).toContain("Acceptance criterion 1 judged unmet without a structured finding");
  });

  it("keeps minor findings advisory: they never block an approval", async () => {
    const { state, coderPrompts } = await run({ values: ["42"], reviews: [verdict("approve", [finding({ severity: "minor", reproduction: "exit 1" })])] });
    expect(state.outcome).toBe("success");
    expect(coderPrompts).toHaveLength(1);
  });

  it("keeps legacy verdicts without a findings field unchanged", async () => {
    const { state, coderPrompts, reviewerPrompts } = await run({ values: ["40", "42"], reviews: [verdict("revise", undefined, [1], ["value is 40"]), verdict("approve", undefined)] });
    expect(state.outcome).toBe("success");
    expect(reviewerPrompts).toHaveLength(2);
    expect(coderPrompts[1]).toContain("value is 40");
    expect(state.reviews[0]!.findings).toBeUndefined();
  });
});
