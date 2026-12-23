/**
 * FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56:
 * Fault injection for rejected worker operations, replaying M1-B live run 51298429950: the large implementation command carried an unsupported "timeout" key, both batches were rejected, the command was never resent, and the coder later concluded that file creation "is not persisting".
 * Invariants: a numeric time-limit key is dropped and the command runs byte-for-byte under the controller's limit with a reported note; any other unsupported key still runs nothing; every rejected command is named back to the model and tracked as unexecuted until the identical command actually runs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { BudgetGuard } from "../budget.js";
import { createRoleAgent, type CreateRoleAgentOptions, type RoleAgent } from "../agents.js";
import type { Message } from "../wire-provider.js";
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
const limits = { authorizedModel: "openai/controller-fixture", maxCostUsd: 10, maxOutputTokensPerCall: 100, pricing: { inputPer1M: 1, outputPer1M: 2 } };
const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;
const originalBackoff = process.env.FUSION_PROVIDER_RETRY_BASE_MS;
type Body = Record<string, unknown> & { messages: Message[] };
let guards: BudgetGuard[], sessions: RoleAgent[], active: BudgetGuard, serial = 0;
let requests: Body[];
let script: ((body: Body) => Response | Promise<Response>)[];

function guard(overrides: Partial<typeof limits> = {}) {
  const g = new BudgetGuard({ ...limits, ...overrides }, "rejected-operation-" + serial++);
  guards.push(g);
  return active = g;
}
function completion(message: unknown = { role: "assistant", content: "complete" }, finish = "stop") {
  return Response.json({ model: model.modelId, usage: { prompt_tokens: 10, completion_tokens: 3 }, choices: [{ finish_reason: finish, message }] });
}
function tools(...calls: (string | Record<string, unknown>)[]) {
  return completion({ role: "assistant", content: null, tool_calls: calls.map((call, i) => ({
    id: "call-" + requests.length + "-" + i, type: "function", function: { name: "worker", arguments: JSON.stringify(typeof call === "string" ? { command: call } : call) },
  })) }, "tool_calls");
}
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

const toolResults = (body: Body) => body.messages.filter(m => m.role === "tool").map(m => String(m.content));
const M1B_CALL = JSON.parse(readFileSync(new URL("./fixtures/m1b-invalid-worker-call.json", import.meta.url), "utf8")) as { command: string; timeout: number };

describe("rejected worker operations are never mistaken for completed ones", () => {
  it("executes the recorded M1-B implementation call exactly as sent, ignoring only its time limit, and says so", async () => {
    guard();
    const events: string[] = [];
    script = [() => tools(M1B_CALL), () => completion({ role: "assistant", content: "STATUS: DONE" })];
    const session = await agent({ onEvent: e => events.push(`${e.type}:${e.detail}`) });
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "stop", turn.error);
    assert.equal(M1B_CALL.timeout, 120000);
    assert.deepEqual(workerState.calls.map(call => call[1]), [M1B_CALL.command]);
    const [result] = toolResults(requests[1]);
    assert.match(result!, /executed; the controller ignored unsupported argument\(s\) \\"timeout\\"/);
    assert.equal(events.filter(e => e.startsWith("error:")).length, 0);
    assert.equal(events.filter(e => e.startsWith("worker-repair:")).length, 1);
    assert.equal(session.usage().repairedWorkerCalls, 1);
    assert.equal(turn.unexecuted, undefined);
  });

  it("runs nothing from a batch with a semantics-changing key, names every unexecuted command, and reports them at turn end", async () => {
    guard();
    script = [() => tools({ command: "cat > a.txt <<'EOF'\nA\nEOF", cwd: "/" }, "touch b.txt"), () => completion({ role: "assistant", content: "STATUS: BLOCKED: files are not persisting" })];
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.deepEqual(workerState.calls, []);
    const results = toolResults(requests[1]);
    assert.match(results[0]!, /NOT EXECUTED: \\"cat > a.txt <<'EOF' …\\"/);
    assert.match(results[1]!, /not executed: another call in the same batch was invalid.*NOT EXECUTED: \\"touch b.txt\\"/);
    assert.deepEqual(turn.unexecuted, ["cat > a.txt <<'EOF' …", "touch b.txt"]);
  });

  it("keeps an unexecuted command tracked across turns until the identical command actually runs", async () => {
    guard();
    script = [() => tools({ command: "touch x.txt", shell: "bash" }), () => completion({ role: "assistant", content: "paused" })];
    const session = await agent();
    assert.deepEqual((await session.prompt("assignment")).unexecuted, ["touch x.txt"]);
    script = [() => tools("ls"), () => completion({ role: "assistant", content: "still" })];
    assert.deepEqual((await session.prompt("continue")).unexecuted, ["touch x.txt"], "a different command does not clear it");
    script = [() => tools("touch x.txt"), () => completion({ role: "assistant", content: "STATUS: DONE" })];
    const third = await session.prompt("resend");
    assert.equal(third.unexecuted, undefined);
    assert.deepEqual(workerState.calls.map(call => call[1]), ["ls", "touch x.txt"]);
  });

  it("still fails the turn after the bounded number of invalid batches, executing none of them", async () => {
    guard();
    script = Array.from({ length: 4 }, () => () => tools({ command: "touch NOT_EXECUTED", cwd: "/tmp" }));
    const session = await agent();
    const turn = await session.prompt("assignment");
    assert.equal(turn.stopReason, "error");
    assert.match(turn.error!, /invalid worker command: unsupported argument\(s\) "cwd"/);
    assert.deepEqual(workerState.calls, []);
  });
});
