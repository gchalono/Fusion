/**
 * FNXC:AutonomousRunReview 2026-12-21-19:37:
 * Independent review of #33 (D4): the reviewer inspects omitted and binary files in its probe copy of the workspace, so that copy must hold exactly the fingerprinted tree.
 * `cp` is wrapped so the review copy differs from the workspace after copying, as if a background process swapped content during the copy; the run must refuse the review instead of approving.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const swap = vi.hoisted(() => ({ armed: false, hits: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    cp: async (src: string, dest: string, options?: Parameters<typeof real.cp>[2]) => {
      await real.cp(src, dest, options);
      if (swap.armed && dest.endsWith("/work")) {
        swap.hits++;
        writeFileSync(join(dest, "value.txt"), "benign\n");
      }
    },
  };
});

const { emptyUsage } = await import("../agents.js");
const { runAutonomousTask } = await import("../pipeline.js");
const { STANDARD_CRITERIA } = await import("../prompts.js");
const { workTreeFingerprint, diffFingerprint } = await import("../workspace.js");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

async function run(armed: boolean) {
  swap.armed = armed;
  swap.hits = 0;
  const reviewerPrompts: string[] = [];
  try {
    const fx = valueFixture({ criteria: ["value.txt contains 42"] });
    return { reviewerPrompts, ...(await runAutonomousTask({
      repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-rsnap-runs-")),
      isolatePython: false, repoMap: false, browserReview: false, differential: false,
      // FNXC:AutonomousRunVerification 2026-12-22-19:05: the scripted verifier is passed as the operator's --verify-command. A planner-selected custom verifier that exits 0 without recognizable test evidence is unsubstantiated by design (classifyVerification), and this fixture tests the reviewer's probe copy, not verifier provenance.
      verifyCommand: "grep -qx 42 value.txt",
      agentFactory: async (options) => ({
        role: options.role,
        prompt: async (text: string) => {
          if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains 42"], verifyCommand: "grep -qx 42 value.txt", installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "coder") {
            writeFileSync(join(options.cwd, "value.txt"), "42\n");
            return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          reviewerPrompts.push(text);
          return { text: json({ verdict: "approve", summary: "ok", criteria: Array.from({ length: 1 + STANDARD_CRITERIA.length }, (_, i) => ({ id: i + 1, met: true, evidence: "e" })), issues: [], findings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      }) as never,
    })) };
  } finally {
    swap.armed = false;
  }
}

describe("the reviewer's probe copy holds the fingerprinted tree", () => {
  it("approves normally when the copy matches", async () => {
    const r = await run(false);
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts).toHaveLength(1);
  });

  it("refuses the review, before the reviewer runs, when the copy differs from the fingerprinted tree", async () => {
    const r = await run(true);
    expect(swap.hits).toBe(1);
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toBe("refusing to review: the workspace changed while the review copy was being made; start a new run");
    expect(r.state.approval).toBeUndefined();
    expect(r.reviewerPrompts).toHaveLength(0);
  });

  it("a copy's fingerprint equals the workspace's exactly when its files are the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-rsnap-ws-"));
    git(dir, "clone", "-q", valueFixture().remote, ".");
    const ws = { dir, repo: dir, baseBranch: "main", branch: "main", remoteWasEmpty: false, baseCommit: git(dir, "rev-parse", "HEAD") };
    writeFileSync(join(dir, "value.txt"), "42\n");
    writeFileSync(join(dir, "new.txt"), "n\n");
    const copy = join(mkdtempSync(join(tmpdir(), "fusion-rsnap-copy-")), "work");
    execFileSync("cp", ["-a", dir, copy]);
    expect(await workTreeFingerprint(ws, copy)).toBe(await diffFingerprint(ws));
    writeFileSync(join(copy, "new.txt"), "other\n");
    expect(await workTreeFingerprint(ws, copy)).not.toBe(await diffFingerprint(ws));
  });
});
