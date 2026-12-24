/*
FNXC:AutonomousRunProvider 2026-12-22-20:10:
`fn run --record-exchanges` (M1 authentic recordings): the real controller transport with a synthetic fetch records bodies only, the file replays through the recorded-provider transport with no HTTP, and no credential value (environment key, Authorization header, error-body echo) ever reaches the file.
No network and no provider spend.
*/
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BudgetGuard } from "../budget.js";
import { credentialValues, openExchangeRecorder, recordingPath, RECORDING_SCHEMA } from "../exchange-recorder.js";
import { controllerTransport, type Message } from "../wire-provider.js";

const CANARY = "sk-test-CANARY-7f3c9a1e5b2d4c6e8a0b";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const saved = { key: process.env.OPENAI_API_KEY, enable: process.env.FUSION_ENABLE_REPLAY, file: process.env.FUSION_REPLAY_FILE, cursor: process.env.FUSION_REPLAY_CURSOR_FILE };
let dir: string;
const guards: BudgetGuard[] = [];
const guard = (authorizedModel: string) => {
  const g = new BudgetGuard({ maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 16, authorizedModel }, `recorder-${guards.length}-${Date.now()}`);
  guards.push(g);
  return g;
};
const completion = (message: Record<string, unknown>, finish = "stop") => ({ model: "fixture", choices: [{ finish_reason: finish, message: { role: "assistant", ...message } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
const open = (overrides: Partial<Parameters<typeof openExchangeRecorder>[0]> = {}) =>
  openExchangeRecorder({ path: join(dir, "exchanges.json"), model: "fixture", runId: "run-1", resume: false, modelCallsSoFar: 0, forbiddenRoots: [], secrets: [CANARY], ...overrides });

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "fn-record-")));
  process.env.OPENAI_API_KEY = CANARY;
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const g of guards.splice(0)) g.close();
  const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  restore("OPENAI_API_KEY", saved.key);
  restore("FUSION_ENABLE_REPLAY", saved.enable);
  restore("FUSION_REPLAY_FILE", saved.file);
  restore("FUSION_REPLAY_CURSOR_FILE", saved.cursor);
  rmSync(dir, { recursive: true, force: true });
});

describe("fn run --record-exchanges", () => {
  it("records live controller exchanges as bodies only, mode 0600, and the recording replays them with no HTTP", async () => {
    const replies = [
      completion({ content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "worker", arguments: '{"command":"cat README.md"}' } }] }, "tool_calls"),
      completion({ content: "done" }),
    ];
    const sent: Array<{ body: string; authorization: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent.push({ body: String(init.body), authorization: (init.headers as Record<string, string>).Authorization });
      return new Response(JSON.stringify(replies[sent.length - 1]), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const recorder = open();
    const live = controllerTransport({ provider: "openai", modelId: "fixture" }, guard("openai/fixture"), () => {}, recorder);
    const first: Message[] = [{ role: "user", content: "assignment" }];
    const liveOne = await live(first, new AbortController().signal, "turn");
    const second: Message[] = [...first, liveOne, { role: "tool", tool_call_id: "call-1", content: "readme" }];
    const liveTwo = await live(second, new AbortController().signal, "turn");
    expect(sent.map((s) => s.authorization)).toEqual([`Bearer ${CANARY}`, `Bearer ${CANARY}`]);

    const text = readFileSync(recorder.path, "utf8");
    expect(statSync(recorder.path).mode & 0o777).toBe(0o600);
    const doc = JSON.parse(text);
    expect(doc).toMatchObject({ schema: RECORDING_SCHEMA, model: "fixture", runId: "run-1", failures: [] });
    expect(doc.exchanges.map((x: { requestBody: string }) => x.requestBody)).toEqual(sent.map((s) => s.body));
    expect(doc.exchanges.map((x: { requestSha256: string }) => x.requestSha256)).toEqual(sent.map((s) => digest(s.body)));
    expect(doc.exchanges.map((x: { response: unknown }) => x.response)).toEqual(replies);
    for (const x of doc.exchanges) expect(x.responseSha256).toBe(digest(x.responseBody));
    expect(text).not.toContain(CANARY);
    expect(text).not.toMatch(/authorization|bearer/i);

    // Round trip: the same controller requests replay from the recording, through production validation, without HTTP.
    const http = vi.fn(() => { throw new Error("HTTP must never run during replay"); });
    vi.stubGlobal("fetch", http);
    process.env.FUSION_ENABLE_REPLAY = "1";
    process.env.FUSION_REPLAY_FILE = recorder.path;
    process.env.FUSION_REPLAY_CURSOR_FILE = join(dir, "cursor.json");
    const replay = controllerTransport({ provider: "replay", modelId: "fixture" }, guard("replay/fixture"), () => {});
    expect(await replay(first, new AbortController().signal, "turn")).toEqual(liveOne);
    expect(await replay(second, new AbortController().signal, "turn")).toEqual(liveTwo);
    expect(http).not.toHaveBeenCalled();
  });

  it("keeps a provider error as status and digest only, even when its body echoes the key", async () => {
    const errorBody = JSON.stringify({ error: { message: `Incorrect API key provided: ${CANARY}` } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(errorBody, { status: 401 })));
    const recorder = open();
    const live = controllerTransport({ provider: "openai", modelId: "fixture" }, guard("openai/fixture"), () => {}, recorder);
    await expect(live([{ role: "user", content: "x" }], new AbortController().signal, "turn")).rejects.toThrow(/^401/);
    const text = readFileSync(recorder.path, "utf8");
    expect(text).not.toContain(CANARY);
    const doc = JSON.parse(text);
    expect(doc.exchanges).toEqual([]);
    expect(doc.failures).toEqual([expect.objectContaining({ status: 401, responseBytes: Buffer.byteLength(errorBody), responseSha256: digest(errorBody) })]);
  });

  it("fails closed rather than writing a response that contains the credential", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(completion({ content: `leaked ${CANARY}` }))));
    const recorder = open();
    const before = readFileSync(recorder.path, "utf8");
    const live = controllerTransport({ provider: "openai", modelId: "fixture" }, guard("openai/fixture"), () => {}, recorder);
    await expect(live([{ role: "user", content: "x" }], new AbortController().signal, "turn")).rejects.toThrow(/would contain a credential/);
    expect(readFileSync(recorder.path, "utf8")).toBe(before);
    expect(readFileSync(recorder.path, "utf8")).not.toContain(CANARY);
  });

  /*
  FNXC:AutonomousRunEvidence 2026-12-24-09:18: every credential in the controller environment, not only the provider key, is refused, in raw and JSON-escaped form.
  */
  it("refuses every credential-named environment value, raw or JSON-escaped, and ignores non-credentials", () => {
    const env = { GH_TOKEN: "ghp_deliveryTOKEN0123456789", GITHUB_TOKEN: "ghs_workflow0123456789", AWS_SECRET_ACCESS_KEY: "aws\\secret\"quoted0123", HOME: "/home/runner-long-path", PATH: "/usr/bin:/bin:/usr/local", PATTERN: "not-a-credential-value", SHORT_TOKEN: "abc" };
    expect(credentialValues(env).sort()).toEqual([env.AWS_SECRET_ACCESS_KEY, env.GH_TOKEN, env.GITHUB_TOKEN].sort());
    const recorder = open({ secrets: credentialValues(env) });
    const before = readFileSync(recorder.path, "utf8");
    // The delivery token echoed in a response body: raw bytes in the serialized recording.
    expect(() => recorder.exchange('{"a":1}', 200, `remote: https://x-access-token:${env.GH_TOKEN}@github.com/o/r`, { ok: true })).toThrow(/would contain a credential/);
    // A secret with a quote and a backslash appears only JSON-escaped in the serialized recording.
    expect(() => recorder.exchange('{"a":2}', 200, "{}", { echoed: env.AWS_SECRET_ACCESS_KEY })).toThrow(/would contain a credential/);
    expect(readFileSync(recorder.path, "utf8")).toBe(before);
    // Values of non-credential variables are recorded normally.
    recorder.exchange('{"a":3}', 200, "{}", { cwd: env.HOME, note: env.PATTERN });
    expect(readFileSync(recorder.path, "utf8")).toContain(env.PATTERN);
  });

  it("refuses a second model, an existing file on a fresh run, and paths a sandbox can reach", () => {
    const recorder = open();
    expect(() => controllerTransport({ provider: "openai", modelId: "other" }, guard("openai/other"), () => {}, recorder)).toThrow(/one model per file/);
    expect(() => open()).toThrow(/already exists/);
    expect(() => recordingPath("relative.json", [])).toThrow(/absolute/);
    expect(() => recordingPath(join(dir, "missing", "x.json"), [])).toThrow(/does not exist/);
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "sub"), { recursive: true });
    expect(() => recordingPath(join(repo, "sub", "x.json"), [repo])).toThrow(/outside the candidate workspace/);
    const scratch = join(tmpdir(), `fusion-review-${process.pid}-${Date.now()}`);
    mkdirSync(scratch);
    try {
      expect(() => recordingPath(join(scratch, "x.json"), [])).toThrow(/sandbox scratch/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    writeFileSync(join(dir, "target.json"), "{}");
    symlinkSync(join(dir, "target.json"), join(dir, "link.json"));
    expect(() => recordingPath(join(dir, "link.json"), [])).toThrow(/symbolic link/);
  });

  it("continues the same recording on resume and refuses another run's file, a switched path or a late start", () => {
    const first = open();
    first.exchange('{"a":1}', 200, '{"model":"fixture"}', { model: "fixture" });
    const resumed = open({ resume: true, stored: first.path, modelCallsSoFar: 1 });
    resumed.exchange('{"a":2}', 200, '{"model":"fixture"}', { model: "fixture" });
    expect(JSON.parse(readFileSync(first.path, "utf8")).exchanges.map((x: { requestBody: string }) => x.requestBody)).toEqual(['{"a":1}', '{"a":2}']);
    expect(() => open({ resume: true, runId: "run-2", modelCallsSoFar: 1 })).toThrow(/another run or model/);
    expect(() => open({ resume: true, path: join(dir, "other.json"), stored: first.path, modelCallsSoFar: 1 })).toThrow(/cannot switch/);
    expect(() => open({ resume: true, path: join(dir, "late.json"), modelCallsSoFar: 3 })).toThrow(/cannot start on resume/);
    expect(existsSync(join(dir, "late.json"))).toBe(false);
  });
});
