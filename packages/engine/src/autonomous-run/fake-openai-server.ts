/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Deterministic OpenAI-compatible chat-completions server for offline end-to-end tests.
 * It replaces only the model: the real Pi tool loop, real file edits, real shell commands and real git run against it.
 * Each request consumes the next scripted turn (text and/or tool calls); requests are recorded for assertions.
 * Responses stream as SSE when the client requests `stream: true`, matching the openai-completions dialect.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface FakeTurn {
  text?: string;
  toolCalls?: FakeToolCall[];
  /** Simulate output truncation (finish_reason "length"). */
  truncated?: boolean;
  /** Override reported token usage (default 100 prompt / 20 completion). */
  usage?: { prompt_tokens: number; completion_tokens: number; cached_tokens?: number };
  /** FNXC:AutonomousRunBudget 2026-12-21-05:15: answer with an HTTP error instead of a completion (e.g. a provider's context-overflow 400). */
  httpError?: { status: number; message: string };
}

/** A turn, or a function deciding the turn from the incoming request body. */
export type FakeScriptEntry = FakeTurn | ((request: FakeRequest) => FakeTurn);

export interface FakeRequest {
  model: string;
  messages: Array<{ role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string }>;
  tools?: Array<{ function?: { name?: string } }>;
  stream?: boolean;
  [key: string]: unknown;
}

export interface FakeOpenAIServer {
  baseUrl: string;
  requests: FakeRequest[];
  /** Remaining unconsumed scripted turns. */
  remaining(): number;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Last user/tool message text, handy for script functions. */
export function lastMessageText(request: FakeRequest): string {
  const last = request.messages[request.messages.length - 1];
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  if (Array.isArray(last.content)) {
    return last.content.map((part) => (typeof part === "object" && part && "text" in part ? String((part as { text: unknown }).text) : "")).join("");
  }
  return "";
}

/** Alternative to a flat script: decide every turn from the request (e.g. route by role system prompt). Return undefined when exhausted. */
export type FakeRouter = (request: FakeRequest) => FakeTurn | undefined;

export async function startFakeOpenAIServer(script: FakeScriptEntry[] | FakeRouter): Promise<FakeOpenAIServer> {
  const router = typeof script === "function" ? script : undefined;
  const queue: FakeScriptEntry[] = typeof script === "function" ? [] : [...script];
  const requests: FakeRequest[] = [];
  let callCounter = 0;
  const server: Server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(await readBody(req)) as FakeRequest;
    requests.push(body);
    const entry: FakeScriptEntry | undefined = router ? router(body) : queue.shift();
    if (!entry) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fake server script exhausted" } }));
      return;
    }
    const turn = typeof entry === "function" ? entry(body) : entry;
    if (turn.httpError) {
      res.writeHead(turn.httpError.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: turn.httpError.message, type: "invalid_request_error", code: "context_length_exceeded", param: "messages" } }));
      return;
    }
    const toolCalls = (turn.toolCalls ?? []).map((call) => ({
      id: `call_${++callCounter}`,
      type: "function" as const,
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
    const finishReason = turn.truncated ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop";
    const prompt = turn.usage?.prompt_tokens ?? 100;
    const completion = turn.usage?.completion_tokens ?? 20;
    const usage = {
      prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
      ...(turn.usage?.cached_tokens ? { prompt_tokens_details: { cached_tokens: turn.usage.cached_tokens } } : {}),
    };
    const id = `chatcmpl-${requests.length}`;
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id, object: "chat.completion", created: 0, model: body.model,
        choices: [{ index: 0, finish_reason: finishReason, message: { role: "assistant", content: turn.text ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
        usage,
      }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      send({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    chunk({ role: "assistant" });
    if (turn.text) chunk({ content: turn.text });
    toolCalls.forEach((call, index) => chunk({ tool_calls: [{ index, ...call }] }));
    chunk({}, finishReason);
    send({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [], usage });
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    remaining: () => queue.length,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
