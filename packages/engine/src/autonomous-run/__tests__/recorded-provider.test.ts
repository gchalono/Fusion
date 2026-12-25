import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetGuard } from "../budget.js";
import { controllerTransport, type Message } from "../wire-provider.js";
import { recordedCompletion } from "../recorded-provider.js";

const old = {
  FUSION_ENABLE_REPLAY: process.env.FUSION_ENABLE_REPLAY,
  FUSION_REPLAY_FILE: process.env.FUSION_REPLAY_FILE,
  FUSION_REPLAY_CURSOR_FILE: process.env.FUSION_REPLAY_CURSOR_FILE,
};
let directory: string | undefined;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const reply = (text: string) => ({
  model: "fixture",
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }],
  usage: { prompt_tokens: 10, completion_tokens: 2 },
});
function fixture(exchanges: Array<{ request: string; response?: unknown }>) {
  directory = mkdtempSync(join(tmpdir(), "fn-replay-"));
  const file = join(directory, "responses.json");
  const cursor = join(directory, "cursor.json");
  const content = {
    schema: "fusion-recorded-chat-v1", model: "fixture",
    exchanges: exchanges.map(x => ({ requestSha256: digest(x.request), response: x.response ?? reply(x.request) })),
  };
  writeFileSync(file, JSON.stringify(content));
  process.env.FUSION_ENABLE_REPLAY = "1";
  process.env.FUSION_REPLAY_FILE = file;
  process.env.FUSION_REPLAY_CURSOR_FILE = cursor;
  return { file, cursor };
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(old) as Array<keyof typeof old>) {
    if (old[key] === undefined) delete process.env[key];
    else process.env[key] = old[key];
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});
describe("recorded controller provider (no network)", () => {
  it("consumes strictly ordered tool and text turns across a new invocation", () => {
    const first = reply("initial");
    first.choices[0]!.finish_reason = "tool_calls";
    (first.choices[0]!.message as unknown as Record<string, unknown>).tool_calls = [{
      id: "tool-1", type: "function", function: { name: "worker", arguments: '{"command":"cat README.md"}' },
    }];
    const { cursor } = fixture([{ request: "turn-1", response: first }, { request: "turn-2", response: reply("finished") }]);
    expect(recordedCompletion("fixture", "turn-1")).toEqual(first);
    expect(JSON.parse(readFileSync(cursor, "utf8")).next).toBe(1);
    expect(recordedCompletion("fixture", "turn-2")).toEqual(reply("finished"));
    expect(JSON.parse(readFileSync(cursor, "utf8")).next).toBe(2);
    expect(() => recordedCompletion("fixture", "turn-2")).toThrow(/exhausted/);
  });
  it("refuses mismatched requests without consuming an exchange", () => {
    const { cursor } = fixture([{ request: "expected" }]);
    expect(() => recordedCompletion("fixture", "unexpected")).toThrow(/request mismatch/);
    expect(() => readFileSync(cursor, "utf8")).toThrow();
    expect(recordedCompletion("fixture", "expected")).toEqual(reply("expected"));
  });
  it("requires explicit development activation, never falls back to a real provider", () => {
    fixture([{ request: "only" }]);
    delete process.env.FUSION_ENABLE_REPLAY;
    expect(() => recordedCompletion("fixture", "only")).toThrow(/explicit activation/);
  });
  it("refuses recording replacement across resume", () => {
    const { file } = fixture([{ request: "a" }, { request: "b" }]);
    recordedCompletion("fixture", "a");
    const changed = JSON.parse(readFileSync(file, "utf8"));
    changed.exchanges[1].requestSha256 = digest("replaced");
    writeFileSync(file, JSON.stringify(changed));
    expect(() => recordedCompletion("fixture", "b")).toThrow(/cursor identity/);
  });
  it("refuses malformed, model-mismatched and missing-usage responses", () => {
    fixture([{ request: "a", response: { model: "fixture", choices: [] } }]);
    expect(() => recordedCompletion("fixture", "a")).toThrow(/required model, choices or usage/);
  });

  it("runs real controller transport with exact recorded request and no HTTP", async () => {
    const messages: Message[] = [{ role: "system", content: "independent replay transport test" }];
    const body = JSON.stringify({ model: "fixture", messages, stream: false, max_completion_tokens: 16 });
    const { cursor } = fixture([{ request: body, response: reply("controller delivered") }]);
    const http = vi.fn(() => { throw new Error("HTTP must never run during replay"); });
    vi.stubGlobal("fetch", http);
    const guard = new BudgetGuard({
      maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 },
      maxOutputTokensPerCall: 16, authorizedModel: "replay/fixture",
    }, "recorded-controller-transport");
    const costs: number[] = [];
    const send = controllerTransport({ provider: "replay", modelId: "fixture" }, guard, (_usage, cost) => costs.push(cost));
    await expect(send(messages, new AbortController().signal, "summary")).resolves.toEqual({
      role: "assistant", content: "controller delivered",
    });
    expect(http).not.toHaveBeenCalled();
    expect(costs).toHaveLength(1);
    expect(guard.snapshot().settled).toBe(1);
    expect(JSON.parse(readFileSync(cursor, "utf8")).next).toBe(1);
    await expect(send(messages, new AbortController().signal, "summary")).rejects.toThrow(/exhausted/);
    expect(http).not.toHaveBeenCalled();
  });

  it("rejects malformed replay responses through production controller validation", async () => {
    const messages: Message[] = [{ role: "user", content: "reject invalid model output" }];
    const body = JSON.stringify({ model: "fixture", messages, stream: false, max_completion_tokens: 16 });
    fixture([{ request: body, response: {
      model: "fixture", usage: { prompt_tokens: 10, completion_tokens: 2 },
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "" } }],
    } }]);
    const http = vi.fn(() => { throw new Error("unexpected HTTP"); });
    vi.stubGlobal("fetch", http);
    const guard = new BudgetGuard({
      maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 },
      maxOutputTokensPerCall: 16, authorizedModel: "replay/fixture",
    }, "recorded-controller-invalid");
    const send = controllerTransport({ provider: "replay", modelId: "fixture" }, guard, () => {});
    await expect(send(messages, new AbortController().signal, "summary")).rejects.toThrow(/incomplete provider response/);
    expect(http).not.toHaveBeenCalled();
    expect(guard.snapshot().settled).toBe(1);
  });
});
