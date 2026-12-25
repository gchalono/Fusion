/**
 * FNXC:AutonomousRunDelivery 2026-12-22-05:13:
 * Shared delivery fixture, moved unchanged out of delivery.test.ts so the repeat-timeout resume-drift case could be quarantined as its own file (delivery-resume-drift.test.ts) without evicting the rest of the delivery coverage.
 * One coder turn writes 42; the reviewer approves; every remote is built by the value-CLI fixture with its operator source scope.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import type { SourceScope } from "../source-scope.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

/*
FNXC:AutonomousRunReview 2026-12-23-22:59:
Scripted verdicts assess every plan criterion: the operator check the controller fixes at the front, the planner's one obligation, then the standard criteria (pipeline.ts since 0f42b1b0).
The former 1 + standard count left the last criterion unassessed, so every scripted approval was malformed and escalated (baseline failures in hosted runs 51417769358 and 51444374564).
*/
export const CRITERIA = 2 + STANDARD_CRITERIA.length;
export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
export const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

/** Operator scope of each remote built here (FNXC:AutonomousRunDelivery note in the header). */
export const scopes = new Map<string, SourceScope>();

export function bareRemote(seedFiles: Record<string, string> = {}): string {
  const fx = valueFixture({ criteria: ["value.txt contains 42"], extraFiles: seedFiles });
  scopes.set(fx.remote, fx.scope);
  return fx.remote;
}

export interface Delivered { state: RunState; events: string[]; remote: string; head: string; reviewerPrompts: string[]; files: string[]; value: string; parent: string; mainHead: string; branches: string[] }

/*
FNXC:AutonomousRunVerification 2026-12-23-23:04:
Since 6260b136 (classifyVerification in probes.ts) a planner-selected verifier that is not a recognizable test runner (here a grep of value.txt) never counts as a pass; only an operator-authorized custom verifier does (classifyVerification, pinned in probes.test.ts).
These fixtures always meant their check as the operator's acceptance command, so they pass it as the operator's verifyCommand; without it verification could never pass, repairs looped into "stalled", and delivery never created the run branch (51439534319, 51444374564).
*/
/** One coder turn writes 42 and then runs `sabotage` in the workspace; the reviewer approves. */
export async function deliver(sabotage: (ws: string) => void, remote = bareRemote(), extra: { push?: boolean; pr?: boolean; draftPr?: boolean; runsRoot?: string; runId?: string; inspect?: boolean; duringReview?: (ws: string) => void; changes?: SourceScope["changes"] } = {}): Promise<Delivered> {
  const events: string[] = [];
  const reviewerPrompts: string[] = [];
  let workspaceDir = "";
  const result = await runAutonomousTask({
    repo: remote, task: VALUE_TASK, sourceScope: { ...scopes.get(remote)!, changes: { ...scopes.get(remote)!.changes, ...extra.changes } }, runsRoot: extra.runsRoot ?? mkdtempSync(join(tmpdir(), "fusion-delivery-runs-")), runId: extra.runId,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, push: extra.push ?? true, pr: extra.pr, draftPr: extra.draftPr,
    verifyCommand: "grep -qx 42 value.txt",
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: json({ title: "Set value to 42", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains 42"], verifyCommand: "grep -qx 42 value.txt", installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          workspaceDir = options.cwd;
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          sabotage(options.cwd);
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        reviewerPrompts.push(text);
        // The reviewer works in a probe copy; this writes to the real workspace, as a process the coder left running would.
        extra.duringReview?.(workspaceDir);
        return { text: json({ verdict: "approve", summary: "ok", criteria: Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "e" })), issues: [], findings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  const state = result.state as RunState;
  if (process.env.DEBUG_DELIVERY) console.log(state.outcome, state.failureReason, events.slice(-5));
  if (extra.push === false || extra.inspect === false) return { state, events, reviewerPrompts } as Delivered;
  const branch = state.workspace!.branch;
  const head = git(remote, "rev-parse", `refs/heads/${branch}`);
  return {
    state, events, remote, head, reviewerPrompts,
    files: git(remote, "ls-tree", "-r", "--name-only", head).split("\n"),
    value: git(remote, "show", `${head}:value.txt`),
    parent: git(remote, "rev-parse", `${head}^`),
    mainHead: git(remote, "rev-parse", "refs/heads/main"),
    branches: git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort(),
  };
}

/*
FNXC:AutonomousRunDelivery 2026-12-21-19:14: Codex acceptance F3 (resume trusted state.pushed without re-reading the remote).
FNXC:AutonomousRunDelivery 2026-12-22-03:50:
The three resume cases (remote unchanged, moved, deleted) were one test running six full deliveries: 20 s of its 30 s budget on an idle host, and a timeout under load (flake register, first sighting).
Each case is now its own test with the same assertions; the shared setup is resumeAfterPush.
*/
export async function resumeAfterPush(drift: (remote: string, branch: string, first: Awaited<ReturnType<typeof deliver>>) => void) {
  const remote = bareRemote();
  const runsRoot = mkdtempSync(join(tmpdir(), "fusion-delivery-runs-"));
  const first = await deliver(() => {}, remote, { runsRoot });
  const branch = first.state.workspace!.branch;
  drift(remote, branch, first);
  const statePath = join(first.state.runDir, "state.json");
  const stored = JSON.parse(readFileSync(statePath, "utf8"));
  // As if the process died after the push was saved but before delivery finished.
  Object.assign(stored, { phase: "delivering", outcome: "failed", failureRecoverable: true, failureReason: "interrupted", pushed: true, completedPhases: stored.completedPhases.filter((p: string) => !["delivering", "done"].includes(p)) });
  writeFileSync(statePath, JSON.stringify(stored));
  const second = await deliver(() => {}, remote, { runsRoot, runId: first.state.runId, inspect: false });
  return { remote, branch, first, second };
}

