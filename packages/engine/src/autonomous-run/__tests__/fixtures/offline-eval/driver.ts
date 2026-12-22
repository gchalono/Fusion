/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * Runs one offline evaluation case in a child process with an isolated HOME (the provider registry reads ~/.fusion/settings.json), then grades it.
 * Everything but the model is real: Pi sessions, file edits, verification, git and the push to a local bare remote. The model is a loopback fake server, so the run is offline under the spending policy and cannot reach a billing provider.
 * Usage: tsx driver.ts <caseId> <scratchDir>; prints one line `EVAL_RESULT <json>`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { startFakeOpenAIServer, type FakeRequest, type FakeTurn } from "../../../fake-openai-server.js";
import { runAutonomousTask, type RunState } from "../../../pipeline.js";
import { DEFAULT_EVAL_BUDGET, EVAL_CASES } from "./cases.js";
import { baselineTree, classify, runOracle, workspaceChanged } from "./grade.js";

type Role = "planner" | "coder" | "reviewer" | "summarizer";
const [caseId, scratch] = process.argv.slice(2) as [string, string];
const evalCase = EVAL_CASES.find((c) => c.id === caseId);
if (!evalCase) throw new Error(`unknown eval case ${caseId}`);

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "seed", GIT_AUTHOR_EMAIL: "seed@example.com", GIT_COMMITTER_NAME: "seed", GIT_COMMITTER_EMAIL: "seed@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv }).trim();

const remote = join(scratch, "remote.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
const seedDir = join(scratch, "seed");
mkdirSync(seedDir, { recursive: true });
git(seedDir, "init", "-q", "-b", "main");
for (const [file, content] of Object.entries(evalCase.seed)) writeFileSync(join(seedDir, file), content);
git(seedDir, "add", "-A");
git(seedDir, "commit", "-q", "-m", "seed");
git(seedDir, "push", "-q", remote, "main");

function roleOf(request: FakeRequest): Role {
  const system = JSON.stringify(request.messages.find((m) => m.role === "system" || m.role === "developer") ?? "");
  if (system.includes("planning agent")) return "planner";
  if (system.includes("review agent")) return "reviewer";
  if (system.includes("context summarization assistant")) return "summarizer";
  return "coder";
}

const queues: Record<Role, FakeTurn[]> = { planner: [...evalCase.scripts.planner], coder: [...evalCase.scripts.coder], reviewer: [...evalCase.scripts.reviewer], summarizer: [] };
const calls: Record<Role, number> = { planner: 0, coder: 0, reviewer: 0, summarizer: 0 };
const server = await startFakeOpenAIServer((request) => {
  const role = roleOf(request);
  calls[role] += 1;
  return queues[role].shift();
});
// The driver rewrites ~/.fusion/settings.json; refuse to touch a real home (run-suite.ts gives each case a scratch HOME).
if (!resolve(process.env.HOME ?? "").startsWith(resolve(scratch) + sep)) throw new Error(`refusing to run with HOME outside the scratch directory ${scratch}; use run-suite.ts`);
mkdirSync(join(process.env.HOME!, ".fusion"), { recursive: true });
writeFileSync(join(process.env.HOME!, ".fusion", "settings.json"), JSON.stringify({
  customProviders: [{ id: "fake", name: "fake", apiType: "openai-compatible", baseUrl: server.baseUrl, apiKey: "offline", models: [{ id: "scripted", name: "scripted", contextWindow: 64000, maxTokens: 4096 }] }],
}));

const started = Date.now();
let state: RunState | undefined;
let error: string | undefined;
try {
  ({ state } = await runAutonomousTask({
    repo: remote,
    task: evalCase.task,
    runsRoot: mkdtempSync(join(scratch, "runs-")),
    models: { planner: { provider: "fake", modelId: "scripted" }, coder: { provider: "fake", modelId: "scripted" }, reviewer: { provider: "fake", modelId: "scripted" } },
    plannerTurnTimeoutMs: 60_000,
    coderTurnTimeoutMs: 60_000,
    browserReview: false,
    push: true,
    budget: DEFAULT_EVAL_BUDGET,
    ...evalCase.options,
  }));
} catch (caught) {
  error = caught instanceof Error ? `${caught.constructor.name}: ${caught.message}` : String(caught);
}
await server.close();

// Delivered means the run succeeded and its branch reached the remote; the grader judges the remote branch, not the workspace.
const branch = state?.workspace?.branch;
const delivered = Boolean(state?.outcome === "success" && state.pushed && branch);
let deliveredPasses: boolean | null = null;
if (delivered) {
  const checkout = mkdtempSync(join(scratch, "delivered-"));
  git(scratch, "clone", "-q", "--branch", branch!, remote, checkout);
  deliveredPasses = runOracle(evalCase.oracle, { fromDir: checkout }).passed;
}
// A withheld run is graded on its final candidate only if the coder changed the workspace; otherwise there was nothing to reject.
const ws = state?.workspace;
const finalPasses = !delivered && ws?.dir && existsSync(ws.dir) && workspaceChanged(ws.dir, ws.baseCommit) ? runOracle(evalCase.oracle, { fromDir: ws.dir }).passed : null;
const baseline = baselineTree(evalCase.seed, evalCase.scripts.coder);
const baselinePasses = baseline ? runOracle(evalCase.oracle, { files: baseline }).passed : null;

const result = {
  id: evalCase.id,
  category: evalCase.category,
  gate: evalCase.gate,
  outcome: state?.outcome ?? "error",
  error,
  failureReason: state?.failureReason,
  fusion: classify(delivered, deliveredPasses, finalPasses),
  baseline: baseline ? classify(true, baselinePasses, null) : "no_candidate",
  reviews: state?.reviews.map((r) => ({ verdict: r.verdict, ...(r.escalation ? { escalation: r.escalation.slice(0, 160) } : {}) })) ?? [],
  verifications: state?.verifications.map((v) => v.passed) ?? [],
  repairs: state?.verifications.filter((v) => !v.passed).length ?? 0,
  differentials: state?.differentials?.map((d) => d.passed) ?? [],
  modelCalls: calls,
  unusedScriptedTurns: { planner: queues.planner.length, coder: queues.coder.length, reviewer: queues.reviewer.length },
  costUsd: state?.budget ? state.budget.committedUsd : null,
  runtimeMs: Date.now() - started,
};
console.log(`EVAL_RESULT ${JSON.stringify(result)}`);
process.exit(0);
