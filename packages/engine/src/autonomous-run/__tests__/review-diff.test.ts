/**
 * FNXC:AutonomousRunReview 2026-12-21-12:32:
 * Independent review (R7): the reviewer always sees the complete changed-file manifest; files left out of its diff (too large, binary) must be attested as inspected before an approval counts.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { parseReview, STANDARD_CRITERIA } from "../prompts.js";
import { partitionReviewDiff } from "../review-diff.js";
import { diffAgainstBase, diffManifest, type Workspace } from "../workspace.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const CRITERIA = ["value.txt contains 42", ...STANDARD_CRITERIA];
const met = () => CRITERIA.map((_, i) => ({ id: i + 1, met: true, evidence: "e" }));
const approve = (extra: Record<string, unknown> = {}) => json({ verdict: "approve", summary: "ok", criteria: met(), findings: [], ...extra });

function repo(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "fusion-review-diff-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "value.txt"), "1\n");
  writeFileSync(join(dir, "gone.txt"), "x\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return { dir, base: git("rev-parse", "HEAD") };
}

/** value.txt -> 42, a large text file, a binary file, a deletion. */
function change(dir: string): void {
  writeFileSync(join(dir, "value.txt"), "42\n");
  writeFileSync(join(dir, "big.txt"), "y\n".repeat(40_000));
  writeFileSync(join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255]));
  execFileSync("rm", [join(dir, "gone.txt")]);
}

describe("review diff partition", () => {
  it("lists every changed file and omits only what does not fit or is binary", async () => {
    const { dir, base } = repo();
    change(dir);
    const ws = { dir, baseCommit: base } as Workspace;
    const manifest = await diffManifest(ws);
    expect(manifest).toEqual([
      { path: "big.txt", status: "A", added: 40_000, deleted: 0, binary: false },
      { path: "gone.txt", status: "D", added: 0, deleted: 1, binary: false },
      { path: "logo.png", status: "A", added: 0, deleted: 0, binary: true },
      { path: "value.txt", status: "M", added: 1, deleted: 1, binary: false },
    ]);
    const r = partitionReviewDiff(await diffAgainstBase(ws), manifest);
    expect(r.omitted).toEqual(["big.txt", "logo.png"]);
    expect(r.text).toContain("Changed files (complete list, 4)");
    expect(r.text).toContain("A logo.png (binary)");
    expect(r.text).toContain("+42");
    expect(r.text).toContain("-x");
    expect(r.text.length).toBeLessThan(62_000);
  });

  it("omits every file when the diff cannot be matched to the manifest", () => {
    const r = partitionReviewDiff("diff --git a/a b/a\n+1\n", [{ path: "a", status: "M", added: 1, deleted: 0, binary: false }, { path: "b", status: "A", added: 1, deleted: 0, binary: false }]);
    expect(r.omitted).toEqual(["a", "b"]);
  });

  it("requires an approval to attest every omitted file; a revision does not", () => {
    expect(parseReview(approve(), CRITERIA, 1, ["big.txt", "logo.png"]).malformed?.join()).toMatch(/does not confirm inspecting 2 file\(s\) left out of the diff: big.txt, logo.png/);
    expect(parseReview(approve({ inspected: ["big.txt"] }), CRITERIA, 1, ["big.txt", "logo.png"]).malformed?.join()).toMatch(/1 file\(s\).*logo.png/);
    const attested = parseReview(approve({ inspected: ["logo.png", "big.txt"] }), CRITERIA, 1, ["big.txt", "logo.png"]);
    expect(attested.malformed).toBeUndefined();
    expect(attested.verdict).toBe("approve");
    expect(parseReview(json({ verdict: "revise", summary: "s", criteria: met(), findings: [] }), CRITERIA, 1, ["big.txt"]).malformed).toBeUndefined();
  });
});

/**
 * The pipeline runs use the scoped value-CLI fixture with big.txt authorized: it passes the scope gate (text, under 4 MiB) but its diff exceeds the prompt limit, so the review omits it.
 * Binary files and deletions are refused by every operator scope, so they stay in the partition tests above.
 */
/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
The reviewed plan is the operator check fixed at the front, the planner's obligation (here the same text), then the standard criteria (pipeline.ts since 0f42b1b0); a scripted approval must assess all of them or it is malformed and escalates.
*/
const PLAN_CRITERIA = [CRITERIA[0]!, ...CRITERIA];
const pipelineApprove = (extra: Record<string, unknown> = {}) => json({ verdict: "approve", summary: "ok", criteria: PLAN_CRITERIA.map((_, i) => ({ id: i + 1, met: true, evidence: "e" })), findings: [], ...extra });

async function run(reviews: string[]) {
  const reviewerPrompts: string[] = [];
  const fx = valueFixture({ criteria: [CRITERIA[0]!], bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: { ...fx.scope, changes: { ...fx.scope.changes, "big.txt": "A" } }, runsRoot: mkdtempSync(join(tmpdir(), "fusion-review-diff-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: [CRITERIA[0]], verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          writeFileSync(join(options.cwd, "big.txt"), "y\n".repeat(40_000));
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        const turn = reviewerPrompts.push(text) - 1;
        return { text: reviews[turn] ?? pipelineApprove(), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
  });
  return { state: result.state as RunState, reviewerPrompts };
}

describe("pipeline: omitted files must be attested", () => {
  it("escalates an approval that never confirms inspecting the omitted files", async () => {
    const r = await run([pipelineApprove(), pipelineApprove()]);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.state.approval).toBeUndefined();
    expect(r.reviewerPrompts[0]).toContain("NOT shown below");
    expect(r.reviewerPrompts[0]).toContain("- big.txt");
    expect(r.reviewerPrompts[1]).toContain("left out of the diff");
  });

  it("accepts an approval that attests them", async () => {
    const r = await run([pipelineApprove({ inspected: ["big.txt"] })]);
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts).toHaveLength(1);
  });
});
