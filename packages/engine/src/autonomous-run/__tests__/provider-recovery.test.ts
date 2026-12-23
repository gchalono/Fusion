/**
 * FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47:
 * Fault injection for the controller transport, the only path that sends billable fn run requests.
 * Operator assignment (Fusion autonomous failure recovery): provider interruptions, truncated responses and transient failures must be recovered inside the run, valid partial work must be preserved, persistent failures must terminate within a bound, and recovery must never weaken refusal, budget or integrity rules.
 * Reproduced on candidate 6d27f926 before the fix: one HTTP 503, one socket failure or one `finish_reason: length` ended the turn, poisoned the role session ("cannot reuse a failed session") and failed the run; every case below that expects recovery failed there.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { BudgetGuard } from "../budget.js";
import { createRoleAgent, type CreateRoleAgentOptions, type RoleAgent } from "../agents.js";
import { runAutonomousTask } from "../pipeline.js";
import { REFUSAL_LATCH } from "../provider-errors.js";
import { MAX_TRANSIENT_RETRIES } from "../provider-retry.js";
import type { Message } from "../wire-provider.js";
import { workerState } from "./controller-test-state.js";
import { valueFixture, VALUE_TASK } from "./value-cli-fixture.js";

vi.mock("../sandbox.js", async () => {
  const mock = await import("./controller-test-state.js");
  return { commandSandbox: mock.commandSandbox, runSandboxed: mock.runSandboxed, workerPython: mock.workerPython, sandboxEnv: mock.sandboxEnv };
});
vi.mock("../worker-limits.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../worker-limits.js")>();
  const mock = await import("./controller-test-state.js");
  return { ...actual, admitRun: mock.mockAdmitRun, bindRunGroup: mock.mockBindRunGroup, retireRunGroup: mock.mockRetireRunGroup };
});

const model = { provider: "openai", modelId: "controller-fixture" };
const limits = { authorizedModel: "openai/controller-fixture", maxCostUsd: 10, maxOutputTokensPerCall: 100, pricing: { inputPer1M: 1, outputPer1M: 2 } };
const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;
const originalBackoff = process.env.FUSION_PROVIDER_RETRY_BASE_MS;
type Body = Record<string, unknown> & { messages: Message[] };
let guards: BudgetGuard[], sessions: RoleAgent[], active: BudgetGuard, serial = 0;
let requests: Body[];
let script: ((body: Body) => Response | Promise<Response>)[];

function guard(overrides: Partial<typeof limits> = {}) {
  const g = new BudgetGuard({ ...limits, ...overrides }, "provider-recovery-" + serial++);
  guards.push(g);
  return active = g;
}
function completion(message: unknown = { role: "assistant", content: "complete" }, finish = "stop") {
  return Response.json({ model: model.modelId, usage: { prompt_tokens: 10, completion_tokens: 3 }, choices: [{ finish_reason: finish, message }] });
}
function tools(...commands: string[]) {
  return completion({ role: "assistant", content: null, tool_calls: commands.map((command, i) => ({
    id: "call-" + requests.length + "-" + i, type: "function", function: { name: "worker", arguments: JSON.stringify({ command }) },
  })) }, "tool_calls");
}
const http = (status: number, body = "upstream unavailable", headers: Record<string, string> = {}) => () => new Response(body, { status, headers });
const socket = () => { throw new TypeError("fetch failed: ECONNRESET"); };
async function agent(options: Partial<CreateRoleAgentOptions> = {}) {
  const session = await createRoleAgent({ role: "coder", model, budget: active ?? guard(), cwd: "/synthetic/repo",
    systemPrompt: "trusted system", turnTimeoutMs: 5000, maxToolCallsPerTurn: 8, ...options });
  sessions.push(session);
  return session;
}

beforeEach(() => {
  guards = []; sessions = []; requests = []; script = []; active = undefined!;
  process.env.OPENAI_API_KEY = "synthetic-unit-key";
  // Backoff is real time in production; a 1 ms base keeps the suite fast without fake timers leaking into fetch.
  process.env.FUSION_PROVIDER_RETRY_BASE_MS = "1";
  workerState.calls = []; workerState.kind = "unshare";
  workerState.implementation = async (_sandbox, command) => ({ exitCode: 0, timedOut: false, output: "ran " + command, durationMs: 1, command: String(command) });
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(init?.body as string) as Body;
    assert(active.snapshot().pendingUsd > 0, "dispatch without a pending reservation");
    requests.push(body);
    const next = script.shift();
    if (!next) throw new Error("unscripted provider request " + requests.length);
    return next(body);
  };
});
afterEach(async () => {
  for (const session of sessions) await session.dispose();
  for (const g of guards) { assert.equal(g.snapshot().pendingUsd, 0, "leaked reservation"); g.close(); }
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
  if (originalBackoff === undefined) delete process.env.FUSION_PROVIDER_RETRY_BASE_MS; else process.env.FUSION_PROVIDER_RETRY_BASE_MS = originalBackoff;
});

describe("transient provider failures recover inside the turn", () => {
  for (const [name, fault] of [
    ["HTTP 503", http(503)], ["HTTP 502", http(502)], ["HTTP 500", http(500)], ["HTTP 408", http(408)],
    ["HTTP 429 rate limit", http(429, '{"error":{"code":"rate_limit_exceeded","message":"Rate limit reached"}}')],
    ["socket reset", socket],
  ] as const) it(`retries after ${name}, keeps completed tool work and the session usable`, async () => {
    guard();
    script = [() => tools("write part one"), fault, () => completion({ role: "assistant", content: "done" })];
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "stop", turn.error);
    assert.equal(turn.text, "done");
    // The command that ran before the fault ran exactly once: preserved, not re-executed.
    assert.deepEqual(workerState.calls.map(call => call[1]), ["write part one"]);
    // The retried request is the same conversation: it still carries the completed tool result.
    assert.deepEqual(requests[2].messages, requests[1].messages);
    assert(requests[2].messages.some(m => m.role === "tool" && String(m.content).includes("ran write part one")));
    assert.equal(session.usage().providerRetries, 1);
    // Every attempt was its own reservation, and the failed one is charged in full.
    assert.equal(active.snapshot().reservations, 3);
    assert.equal(active.snapshot().abandoned, 1);
    script = [() => completion({ role: "assistant", content: "next turn" })];
    assert.equal((await session.prompt("follow-up")).text, "next turn", "session still usable after recovery");
  });

  it("honours a provider Retry-After within the turn deadline", async () => {
    guard();
    script = [http(503, "busy", { "retry-after": "0" }), () => completion()];
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "stop", turn.error);
    assert.equal(requests.length, 2);
  });
});

describe("truncated responses are discarded, never executed, and re-requested once", () => {
  it("re-requests a truncated tool call with a concise-output note and runs only the complete one", async () => {
    guard();
    script = [() => tools("half-written heredoc"), () => {
      return completion({ role: "assistant", content: null, tool_calls: [{ id: "cut", type: "function", function: { name: "worker", arguments: '{"command":"cat > a <<EOF' } }] }, "length");
    }, () => tools("write in two smaller commands"), () => completion()];
    // The first scripted tool call is executed normally; the truncated batch must not run.
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "stop", turn.error);
    assert.deepEqual(workerState.calls.map(call => call[1]), ["half-written heredoc", "write in two smaller commands"]);
    const retried = requests[2].messages;
    assert.match(String(retried.at(-1)?.content), /output limit/i);
    assert.equal(retried.at(-1)?.role, "user");
    // The note is outbound only: the next request no longer carries it.
    assert(!requests[3].messages.some(m => /output limit/i.test(String(m.content))));
  });

  it("stops after one truncation retry with the truncation as the error", async () => {
    guard();
    script = [() => completion({ role: "assistant", content: "partial" }, "length"), () => completion({ role: "assistant", content: "partial again" }, "length")];
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.match(turn.error!, /incomplete provider response/);
    assert.equal(requests.length, 2);
    assert.equal(workerState.calls.length, 0);
  });
});

describe("persistent and non-transient failures terminate within a bound", () => {
  it("gives up after the transient retry budget and reports the last failure", async () => {
    guard();
    script = Array.from({ length: 10 }, () => http(503));
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.match(turn.error!, /^503:/);
    assert.equal(requests.length, 1 + MAX_TRANSIENT_RETRIES, "one request plus the transient retry budget");
    assert.equal(session.usage().providerRetries, MAX_TRANSIENT_RETRIES);
    assert.equal(active.snapshot().abandoned, 1 + MAX_TRANSIENT_RETRIES);
  });

  for (const [name, fault, pattern] of [
    ["a policy refusal", () => completion({ role: "assistant", content: null, refusal: "I can't help with that" }), REFUSAL_LATCH],
    ["a content-filter stop", () => completion({ role: "assistant", content: "x" }, "content_filter"), REFUSAL_LATCH],
    ["a refusal delivered as 503", http(503, '{"error":{"code":"content_policy_violation","message":"flagged"}}'), "content_policy_violation"],
    ["an authentication failure", http(401, '{"error":{"code":"invalid_api_key"}}'), "invalid_api_key"],
    ["exhausted quota", http(429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}'), "insufficient_quota"],
    ["a bad request", http(400, '{"error":{"code":"invalid_request_error"}}'), "400"],
    ["a different response model", () => Response.json({ model: "other", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [] }), "differs from the authorized"],
    ["missing usage", () => Response.json({ model: model.modelId, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "x" } }] }), "usage"],
    ["a non-JSON body", () => new Response("<html>"), ""],
  ] as const) it(`never retries ${name}`, async () => {
    guard();
    script = [fault, () => completion()];
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert(turn.error!.includes(pattern), turn.error);
    assert.equal(requests.length, 1);
  });

  it("never retries once the spending ceiling refuses the next reservation", async () => {
    // The guard refuses the second reservation: the retry is refused by the spending authority, not sent.
    const g = guard();
    const reserve = g.guardRequest.bind(g);
    let reservations = 0;
    g.guardRequest = (payload, identity) => { if (++reservations > 1) throw new Error("out of budget: synthetic ceiling"); return reserve(payload, identity); };
    script = [http(503), () => completion()];
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.match(turn.error!, /budget|limit|ceiling/i);
    assert.equal(requests.length, 1);
  });

  it("does not retry past a disposed session", async () => {
    guard();
    let session!: RoleAgent;
    script = [async () => { await session.dispose(); return http(503)(); }, () => completion()];
    session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.equal(requests.length, 1);
  });
});

describe("run-level recovery (pipeline)", () => {
  it("completes planning after a transient provider failure instead of failing the run", async () => {
    const fixture = valueFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "provider-recovery-run-"));
    const plan = JSON.stringify({ title: "Set value to 42", summary: "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains exactly 42"], verifyCommand: "grep -qx 42 value.txt", installCommand: null, differential: null });
    // Planning: one 503, then the plan. Anything after planning stops the run deliberately (the coder's model call is refused as unscripted).
    script = [http(503), () => completion({ role: "assistant", content: plan })];
    try {
      const { state } = await runAutonomousTask({
        repo: fixture.remote, task: VALUE_TASK, runsRoot, sourceScope: fixture.scope,
        isolatePython: false, repoMap: false, browserReview: false, differential: false,
        models: { planner: model, coder: model, reviewer: model },
        // The reviewer-capacity plan gate needs a realistic output cap; the synthetic provider ignores it.
        budget: { ...limits, maxOutputTokensPerCall: 12_000 },
        agentFactory: async options => { active = options.budget!; return agent(options); },
      });
      assert(state.completedPhases.includes("planning"), `planning not completed: ${state.failureReason}`);
      assert(state.plan, "plan recorded");
      assert(existsSync(join(state.runDir, "plan.json")));
      assert.equal(state.usage.planner.providerRetries, 1);
    } finally {
      rmSync(runsRoot, { recursive: true, force: true });
      rmSync(fixture.remote, { recursive: true, force: true });
    }
  });
});
