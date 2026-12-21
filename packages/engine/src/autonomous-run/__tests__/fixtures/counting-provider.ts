/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-07:54:
 * Offline provider-boundary harness for the refusal guard: a local OpenAI-compatible server that counts every HTTP request it receives, and a real Pi AgentSession (not a double) bound to it with Pi's own session auto-retry and transport retries enabled.
 * The request counter is the ground truth for "a terminal refusal triggers no further provider request".
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";

/** One scripted provider reply: an HTTP error (status + raw body), or a streamed completion ending with a finish reason. */
export type ProviderReply = { status: number; body: string } | { finishReason: string; text?: string } | { rawStream: string };

/** OpenAI-compatible chat-completions server on 127.0.0.1:0 that counts every request it receives and replays a script (the last entry repeats). */
export async function startCountingProvider(script: ProviderReply[]): Promise<{ baseUrl: string; requests: () => number; close: () => Promise<void> }> {
  let requests = 0;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      const reply = script[Math.min(requests, script.length - 1)]!;
      requests += 1;
      if ("status" in reply) {
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(reply.body);
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if ("rawStream" in reply) {
        res.end(reply.rawStream);
        return;
      }
      const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.write(chunk({ role: "assistant", content: reply.text ?? "" }, null));
      res.write(chunk({}, reply.finishReason));
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests: () => requests, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A real Pi AgentSession bound to the counting provider, with Pi's own auto-retry enabled (millisecond backoff) and provider transport retries configured. */
export async function realPiSession(baseUrl: string, retry: { maxRetries?: number; providerRetries?: number } = {}): Promise<{ session: AgentSession; removeDir: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "fn-refusal-"));
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerProvider("counting", {
    baseUrl,
    apiKey: "test-key",
    api: "openai-completions",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64_000, maxTokens: 1000 } as never],
  });
  const model = modelRuntime.getModel("counting", "m");
  if (!model) throw new Error("counting provider model was not registered");
  const settingsManager = SettingsManager.inMemory({
    retry: { enabled: true, maxRetries: retry.maxRetries ?? 3, baseDelayMs: 1, provider: { maxRetries: retry.providerRetries ?? 0, maxRetryDelayMs: 10 } },
    compaction: { enabled: false },
  } as never);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime, model, settingsManager, sessionManager: SessionManager.inMemory(dir), noTools: "all" });
  return { session, removeDir: () => rmSync(dir, { recursive: true, force: true }) };
}
