// FNXC:AutonomousRunBudget 2026-12-22-02:01: D-A direct controller contract, synthetic fetch and worker only.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAutonomousTask } from "../pipeline.js";
import { valueFixture, VALUE_TASK } from "./value-cli-fixture.js";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { BudgetGuard, BudgetOverrunError, type SettleUsage } from "../budget.js";
import { createRoleAgent, type CreateRoleAgentOptions, type RoleAgent } from "../agents.js";
import { controllerTransport, type Message } from "../wire-provider.js";
import { workerState } from "./controller-test-state.js";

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
const limits = { authorizedModel: "openai/controller-fixture", maxCostUsd: 10,
  maxOutputTokensPerCall: 100, pricing: { inputPer1M: 1, outputPer1M: 2 } };
const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;
let guards: BudgetGuard[], sessions: RoleAgent[], active: BudgetGuard, serial = 0;
let requests: { url: string; body: Record<string, unknown> & { messages: Message[] }; signal: AbortSignal }[];
let respond: (body: typeof requests[number]["body"], signal: AbortSignal) => Response | Promise<Response>;
function guard(overrides: Partial<typeof limits> = {}) {
  const g = new BudgetGuard({ ...limits, ...overrides }, "controller-unit-" + serial++);
  guards.push(g);
  return active = g;
}
function completion(message: unknown = { role: "assistant", content: "complete" }, finish = "stop", extra = {}) {
  return Response.json({ model: model.modelId, usage: { prompt_tokens: 10, completion_tokens: 3,
    prompt_tokens_details: { cached_tokens: 2 } }, choices: [{ finish_reason: finish, message }], ...extra });
}
function tools(...commands: string[]) {
  return completion({ role: "assistant", content: null, tool_calls: commands.map((command, i) => ({
    id: "call-" + i, type: "function", function: { name: "worker", arguments: JSON.stringify({ command }) },
  })) }, "tool_calls");
}
async function agent(options: Partial<CreateRoleAgentOptions> = {}) {
  const session = await createRoleAgent({ role: "coder", model, budget: active ?? guard(),
    cwd: "/synthetic/repo", systemPrompt: "trusted system", turnTimeoutMs: 1000, maxToolCallsPerTurn: 2, ...options });
  sessions.push(session);
  return session;
}
function send(g = active, record: (usage: SettleUsage | undefined, cost: number) => void = () => {}) {
  return controllerTransport(model, g, record);
}
const messages: Message[] = [{ role: "user", content: "assignment" }];
const signal = () => AbortSignal.timeout(1000);
beforeEach(() => {
  guards = []; sessions = []; requests = []; active = undefined!;
  process.env.OPENAI_API_KEY = "synthetic-unit-key";
  workerState.calls = []; workerState.kind = "unshare";
  workerState.implementation = async () => ({ exitCode: 0, timedOut: false, output: "worker result", durationMs: 1, command: "test" });
  respond = () => completion();
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.openai.com/v1/chat/completions");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer synthetic-unit-key");
    const body = JSON.parse(init?.body as string);
    assert.equal(body.model, model.modelId);
    assert.equal(body.stream, false);
    assert.equal(body.max_completion_tokens, 100);
    assert(active.snapshot().pendingUsd > 0, "dispatch without a pending reservation");
    requests.push({ url: String(input), body, signal: init!.signal! });
    return respond(body, init!.signal!);
  };
});
afterEach(async () => {
  for (const session of sessions) await session.dispose();
  for (const g of guards) { assert.equal(g.snapshot().pendingUsd, 0, "leaked reservation"); g.close(); }
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalKey;
});
describe("controller transport authority", () => {
  it("refuses unsupported providers, missing credentials and unauthorized identity before dispatch", () => {
    const g = guard();
    for (const wrong of [{ ...model, provider: "anthropic" }, { ...model, modelId: "fallback" }]) {
      assert.throws(() => controllerTransport(wrong, g, () => {}), /unsupported or unpriced/);
    }
    delete process.env.OPENAI_API_KEY;
    assert.throws(() => send(g), /explicit OpenAI API key/);
    assert.equal(requests.length, 0);
    assert.equal(g.snapshot().reservations, 0);
  });
  it("reserves before each simultaneous turn and summary and settles their own ids out of order", async () => {
    const g = guard();
    const pending: (() => void)[] = [];
    const settlements: number[] = [];
    const settle = g.settle.bind(g);
    g.settle = (usage, id, identity) => { settlements.push(id!); return settle(usage, id, identity); };
    const records: [SettleUsage | undefined, number][] = [];
    respond = async body => {
      const output = body.tools ? 7 : 4;
      await new Promise<void>(resolve => pending.push(resolve));
      return completion(undefined, "stop", { usage: { prompt_tokens: 10, completion_tokens: output } });
    };
    const transport = send(g, (usage, cost) => records.push([usage, cost]));
    const first = transport(messages, signal(), "turn", "low");
    const second = transport(messages, signal(), "summary");
    assert.equal(requests.length, 2);
    assert.equal(g.snapshot().reservations, 2);
    assert.equal(g.snapshot().settled, 0);
    assert.equal(requests[0].body.reasoning_effort, "low");
    assert.equal((requests[0].body.tools as unknown[]).length, 1);
    assert.equal(requests[1].body.tools, undefined);
    pending[1](); await second;
    assert.equal(g.snapshot().settled, 1);
    assert(g.snapshot().pendingUsd > 0);
    assert.deepEqual(records[0], [{ input: 10, cacheRead: 0, output: 4 }, .000018]);
    pending[0](); await first;
    assert.deepEqual(settlements, [2, 1]);
    assert.equal(g.snapshot().settled, 2);
    assert.equal(g.snapshot().pendingUsd, 0);
    assert(Math.abs(g.snapshot().committedUsd - .000042) < 1e-12);
  });
  it("a refused reservation sends no turn or summary", async () => {
    const g = guard({ maxCostUsd: .0000001 });
    for (const purpose of ["turn", "summary"] as const) await assert.rejects(send(g)(messages, signal(), purpose), /out of budget/);
    assert.equal(requests.length, 0);
    assert.equal(g.snapshot().reservations, 0);
    assert.equal(g.snapshot().refused, 2);
  });
  it("latches usage exceeding its reservation and forbids further dispatch", async () => {
    const g = guard();
    respond = () => completion(undefined, "stop", { usage: { prompt_tokens: 100000, completion_tokens: 3 } });
    await assert.rejects(send(g)(messages, signal(), "turn"), BudgetOverrunError);
    assert.equal(g.snapshot().overruns, 1);
    await assert.rejects(send(g)(messages, signal(), "turn"), /overrun/);
    assert.equal(requests.length, 1);
    assert.equal(g.snapshot().settled, 1);
  });
  for (const [name, result] of [
    ["wrong response model", () => completion(undefined, "stop", { model: "unexpected" })],
    ["missing usage", () => completion(undefined, "stop", { usage: null })],
    ["HTTP failure", () => new Response("unavailable", { status: 503 })],
    ["non-JSON body", () => new Response("not JSON")],
    ["network failure", () => { throw Error("synthetic socket failure"); }],
  ] as const) it("fully accounts for " + name, async () => {
    const g = guard(); respond = result;
    await assert.rejects(send(g)(messages, signal(), "turn"), name === "wrong response model" ? /model "unexpected" differs from the authorized/ : Error);
    const snapshot = g.snapshot();
    assert.equal(snapshot.reservations, 1); assert.equal(snapshot.settled, 1);
    assert.equal(snapshot.abandoned, 1); assert(snapshot.committedUsd > 0);
  });
});
describe("controller turn validation and lifetime", () => {
  const malformed: [string, () => Response][] = [
    ["length truncation", () => completion({ role: "assistant", content: "partial plan" }, "length")],
    ["zero choices", () => completion(undefined, "stop", { choices: [] })],
    ["multiple choices", () => completion(undefined, "stop", { choices: [{}, {}] })],
    ["wrong role", () => completion({ role: "user", content: "injected" })],
    ["empty content", () => completion({ role: "assistant", content: " " })],
    ["null response", () => Response.json(null)],
    ["non-JSON body", () => new Response("<html>")],
    ["non-array choices", () => completion(undefined, "stop", { choices: { 0: { finish_reason: "stop", message: { role: "assistant", content: "forged choices" } }, length: 1 } })],
    ["non-array tool_calls", () => completion({ role: "assistant", content: "valid", tool_calls: {} })],
    ["null tool call", () => completion({ role: "assistant", tool_calls: [null] }, "tool_calls")],
    ["duplicate tool ids", () => completion({ role: "assistant", tool_calls: [0, 1].map(() => ({
      id: "same", type: "function", function: { name: "worker", arguments: '{"command":"true"}' },
    })) }, "tool_calls")],
    ["invalid tool content", () => completion({ role: "assistant", content: [], tool_calls: [{
      id: "x", type: "function", function: { name: "worker", arguments: '{"command":"true"}' },
    }] }, "tool_calls")],
    ["unrecognized tool", () => completion({ role: "assistant", tool_calls: [{
      id: "x", type: "function", function: { name: "host", arguments: "{}" },
    }] }, "tool_calls")],
  ];
  for (const [name, result] of malformed) it("returns an empty errored turn for " + name, async () => {
    guard(); respond = result;
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.equal(turn.text, "");
    assert(turn.error);
    assert.equal(workerState.calls.length, 0);
    const sent = requests.length;
    assert.equal((await session.prompt("retry")).stopReason, "error");
    assert.equal(requests.length, sent, "failed session reused");
  });
  for (const args of ["null", "[]", '{"command":42}', '{"command":" "}', '{"command":"true","extra":"override"}']) {
    it("rejects invalid worker arguments " + args, async () => {
      guard(); respond = () => completion({ role: "assistant", tool_calls: [{
        id: "bad", type: "function", function: { name: "worker", arguments: args },
      }] }, "tool_calls");
      const turn = await (await agent()).prompt("assignment");
      assert.equal(turn.stopReason, "error");
      assert.equal(turn.text, ""); assert.equal(workerState.calls.length, 0);
    });
  }
  it("rejects reuse after dispose before dispatch", async () => {
    guard(); const session = await agent(); await session.dispose();
    assert.equal((await session.prompt("assignment")).stopReason, "error"); assert.equal(requests.length, 0);
  });
  it("enforces the tool-call limit without a third command or another request", async () => {
    guard(); respond = () => tools("one", "two", "three");
    const turn = await (await agent()).prompt("assignment");
    assert.equal(turn.stopReason, "error"); assert.match(turn.error!, /tool call limit/);
    assert.equal(workerState.calls.length, 2); assert.equal(requests.length, 1);
  });
  it("passes current read-only mounts on every command and preserves role write restrictions", async () => {
    guard(); let mounts = ["/synthetic/base-a"];
    respond = body => body.messages.at(-1)?.role === "tool" ? completion() : tools("read");
    for (const role of ["planner", "coder", "reviewer"] as const) {
      const session = await agent({ role, readOnly: () => mounts, env: { VIRTUAL_ENV: "/synthetic/venv" } });
      assert.equal((await session.prompt("assignment")).stopReason, "stop");
      mounts = ["/synthetic/base-b"];
      assert.equal((await session.prompt("follow-up")).stopReason, "stop");
      const [first, second] = workerState.calls.slice(-2);
      assert.equal(first[2].readOnlyWorkspace, role !== "coder");
      assert.deepEqual(second[2].readOnly, ["/synthetic/venv", "/synthetic/base-b"]);
    }
  });
  for (const mode of ["dispose", "timeout"] as const) it("accounts an interrupted " + mode + " request", async () => {
    const g = guard();
    let dispatched!: () => void;
    const entered = new Promise<void>(resolve => { dispatched = resolve; });
    respond = async (_body, abort) => new Promise<Response>((_resolve, reject) => {
      abort.addEventListener("abort", () => reject(abort.reason), { once: true });
      dispatched();
    });
    const session = await agent({ turnTimeoutMs: mode === "timeout" ? 25 : 1000 });
    const promise = session.prompt("assignment");
    await entered;
    if (mode === "dispose") await session.dispose();
    const turn = await promise;
    assert.equal(turn.stopReason, "error"); assert.equal(turn.text, "");
    assert.equal(g.snapshot().settled, 1); assert.equal(g.snapshot().abandoned, 1);
    assert(g.snapshot().committedUsd > 0);
    assert.equal((await session.prompt("retry")).stopReason, "error"); assert.equal(requests.length, 1);
  });
  it("records a provider overrun in role totals and reports an errored turn", async () => {
    guard(); respond = () => completion(undefined, "stop", { usage: { prompt_tokens: 100000, completion_tokens: 3 } });
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "error"); assert.equal(turn.text, "");
    assert.equal(session.usage().modelCalls, 1);
    assert.equal(session.usage().costUsd, active.snapshot().committedUsd);
    assert.equal(active.snapshot().overruns, 1);
  });
  it("never accepts a response delivered after disposal even if fetch ignores abort", async () => {
    guard(); let finish!: (value: Response) => void;
    respond = () => new Promise(resolve => { finish = resolve; });
    const session = await agent();
    const result = session.prompt("assignment");
    assert.equal(requests.length, 1);
    await session.dispose(); finish(completion());
    const turn = await result;
    assert.equal(turn.stopReason, "error"); assert.equal(turn.text, "");
    assert.equal(active.snapshot().settled, 1);
  });
  it("validates the whole batch before executing an otherwise valid first command", async () => {
    guard(); respond = () => completion({ role: "assistant", tool_calls: [
      { id: "one", type: "function", function: { name: "worker", arguments: '{"command":"true"}' } },
      { id: "two", type: "function", function: { name: "worker", arguments: "null" } },
    ] }, "tool_calls");
    const result = await (await agent()).prompt("assignment");
    assert.equal(result.stopReason, "error"); assert.equal(workerState.calls.length, 0);
  });
  it("refuses a missing worker before creating a transport", async () => {
    guard(); workerState.kind = "none"; await assert.rejects(agent(), /no verified worker/);
    assert.equal(requests.length, 0);
  });
});
describe("controller compaction", () => {
  for (const bytes of [128000, 128001]) it("uses the serialized transcript threshold at " + bytes + " bytes", async () => {
    guard();
    const session = await agent();
    assert.equal((await session.prompt("assignment")).stopReason, "stop");
    const empty = JSON.stringify([{ role: "assistant", content: "complete" }, { role: "user", content: "" },
      { role: "assistant", content: "complete" }]);
    await session.prompt("x".repeat(bytes - Buffer.byteLength(empty)));
    const before = requests.length;
    assert.equal((await session.prompt("next")).stopReason, "stop");
    const expected = bytes > 128000;
    assert.equal(requests.length - before, expected ? 2 : 1);
    assert.equal(session.compactions?.(), expected ? 1 : 0);
    if (expected) {
      const summary = requests[before].body;
      assert.equal(summary.tools, undefined);
      assert.equal(Buffer.byteLength(summary.messages[1].content!), bytes);
      const current = requests[before + 1].body.messages;
      assert.equal(current.length, 4);
      assert.match(current[0].content!, /trusted system/);
      assert.equal(current[1].content, "assignment");
      assert.equal(current[2].content, "complete");
      assert.equal(current[3].content, "next");
    }
  });
  it("emits the authorized compaction event and refuses an unreserved summary", async () => {
    const g = guard();
    const events: string[] = [];
    const session = await agent({ onEvent: event => events.push(event.detail) });
    await session.prompt("assignment"); await session.prompt("x".repeat(128001)); await session.prompt("next");
    assert(events.includes("context compacted by the authorized model"));
    await session.prompt("x".repeat(128001));
    const count = requests.length;
    const reserve = g.guardRequest.bind(g);
    g.guardRequest = (payload, identity) => { if (!payload.tools) throw Error("summary reservation refused"); return reserve(payload, identity); };
    const turn = await session.prompt("next");
    assert.equal(turn.stopReason, "error"); assert.equal(turn.text, "");
    assert.equal(requests.length, count);
  });
});


describe("errored planner integration", () => {
  it("rejects a truncated response carrying a valid plan before completing planning", async () => {
    const fixture = valueFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "controller-planner-"));
    const validPlan = JSON.stringify({ title: "usable plan", steps: ["change value.txt"], acceptanceCriteria: ["value.txt contains 42"] });
    const roles: string[] = [];
    respond = () => completion({ role: "assistant", content: validPlan }, "length");
    try {
      const { state } = await runAutonomousTask({
        repo: fixture.remote, task: VALUE_TASK, runsRoot, sourceScope: fixture.scope,
        isolatePython: false, repoMap: false, browserReview: false, differential: false,
        models: { planner: model, coder: model, reviewer: model }, budget: limits,
        agentFactory: async options => {
          assert.equal(options.role, "planner");
          roles.push(options.role);
          active = options.budget!;
          return agent(options);
        },
      });
      assert.equal(state.outcome, "failed");
      assert.match(state.failureReason!, /planner|planning/);
      assert.equal(state.plan, undefined);
      assert.equal(state.approval, undefined);
      assert.equal(state.completedPhases.includes("planning"), false);
      assert.equal(existsSync(join(state.runDir, "plan.json")), false);
      assert.equal(workerState.calls.length, 0);
      assert.deepEqual(roles, ["planner"]);
      // FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47: a truncation is discarded and re-requested exactly once (provider-retry.ts); a second truncation still fails planning with no plan.
      assert.equal(requests.length, 2);
      assert.equal(state.budget?.pendingUsd, 0);
    } finally {
      rmSync(runsRoot, { recursive: true, force: true });
      rmSync(fixture.remote, { recursive: true, force: true });
    }
  });
});

// FNXC:AutonomousRunProvider 2026-12-22-20:20: `fn run --record-exchanges` through the real pipeline: the controller records every request it sends, and a path inside the repository refuses the run before any provider request.
describe("run-level exchange recording", () => {
  function plannerRun(fixture: ReturnType<typeof valueFixture>, runsRoot: string, recordExchanges: string) {
    return runAutonomousTask({
      repo: fixture.remote, task: VALUE_TASK, runsRoot, sourceScope: fixture.scope,
      isolatePython: false, repoMap: false, browserReview: false, differential: false,
      models: { planner: model, coder: model, reviewer: model }, budget: limits, recordExchanges,
      agentFactory: async options => { active = options.budget!; return agent(options); },
    });
  }

  it("records each controller request and response body of a run, mode 0600, without the key", async () => {
    const fixture = valueFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "controller-record-"));
    const out = mkdtempSync(join(tmpdir(), "controller-record-out-"));
    const file = join(out, "exchanges.json");
    respond = () => completion({ role: "assistant", content: "{}" }, "length");
    try {
      const { state } = await plannerRun(fixture, runsRoot, file);
      assert.equal(state.outcome, "failed");
      // One truncated response plus its single recovery request, both recorded.
      assert.equal(requests.length, 2);
      assert.equal(state.recordExchanges, file);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const text = readFileSync(file, "utf8");
      assert(!text.includes("synthetic-unit-key"));
      const recording = JSON.parse(text);
      assert.equal(recording.model, model.modelId);
      assert.equal(recording.runId, state.runId);
      assert.equal(recording.exchanges.length, requests.length);
      assert.deepEqual(JSON.parse(recording.exchanges[0].requestBody), requests[0].body);
      assert.equal(recording.exchanges[0].requestSha256, createHash("sha256").update(recording.exchanges[0].requestBody).digest("hex"));
    } finally {
      for (const path of [runsRoot, out, fixture.remote]) rmSync(path, { recursive: true, force: true });
    }
  });

  // FNXC:AutonomousRunProvider 2026-12-25-21:13: a reviewer on another model records to its own derived file (a recording holds one model); the planner's recording keeps the given path.
  it("opens one recording per model when the reviewer uses a different, separately priced model", async () => {
    const fixture = valueFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "controller-record-"));
    const out = mkdtempSync(join(tmpdir(), "controller-record-out-"));
    const file = join(out, "exchanges.json");
    respond = () => completion({ role: "assistant", content: "{}" }, "length");
    try {
      const strong = { provider: "openai", modelId: "strong-fixture" };
      const recorders: Array<[string, string | undefined]> = [];
      const { state } = await runAutonomousTask({
        repo: fixture.remote, task: VALUE_TASK, runsRoot, sourceScope: fixture.scope,
        isolatePython: false, repoMap: false, browserReview: false, differential: false,
        models: { planner: model, coder: model, reviewer: strong },
        budget: { ...limits, additionalPricing: { "openai/strong-fixture": { inputPer1M: 4, outputPer1M: 8 } } }, recordExchanges: file,
        agentFactory: async options => { recorders.push([options.role, options.exchangeRecorder?.model]); active = options.budget!; return agent(options); },
      });
      assert.equal(state.recordExchanges, file);
      assert.deepEqual(recorders, [["planner", model.modelId]]);
      assert.equal(JSON.parse(readFileSync(file, "utf8")).model, model.modelId);
      const second = join(out, "exchanges.strong-fixture.json");
      assert.equal(statSync(second).mode & 0o777, 0o600);
      const recording = JSON.parse(readFileSync(second, "utf8"));
      assert.equal(recording.model, "strong-fixture");
      assert.equal(recording.runId, state.runId);
      assert.equal(recording.exchanges.length, 0);
    } finally {
      for (const path of [runsRoot, out, fixture.remote]) rmSync(path, { recursive: true, force: true });
    }
  });

  it("refuses a recording path inside the repository before any provider request", async () => {
    const fixture = valueFixture();
    const runsRoot = mkdtempSync(join(tmpdir(), "controller-record-"));
    try {
      const { state } = await plannerRun(fixture, runsRoot, join(fixture.remote, "exchanges.json"));
      assert.equal(state.outcome, "failed");
      assert.match(state.failureReason!, /outside the candidate workspace/);
      assert.equal(requests.length, 0);
      assert.equal(existsSync(join(fixture.remote, "exchanges.json")), false);
    } finally {
      rmSync(runsRoot, { recursive: true, force: true });
      rmSync(fixture.remote, { recursive: true, force: true });
    }
  });
});
