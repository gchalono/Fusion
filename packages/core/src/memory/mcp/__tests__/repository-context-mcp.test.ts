import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildKnowledgeGraph } from "../../../knowledge-graph/graph-builder.js";
import { FUSION_MEMORY_MCP_TOOL_IDS } from "../../../config/mcp-builtin-descriptor.js";
import { createMemoryMcpBackends } from "../memory-mcp-backends.js";
import { MemoryMcpHandler } from "../memory-mcp-handler.js";
import { MEMORY_MCP_TOOL_NAMES } from "../memory-mcp-tools.js";

vi.mock("../../recall/index.js", () => ({ appendRecall: vi.fn(), searchRecall: vi.fn() }));

const tool = "graph_repository_context";
const args = { query: "checkout", scopes: ["src"], seedPaths: ["src/checkout.ts"] };
const invoke = (handler: MemoryMcpHandler, arguments_: Record<string, unknown>) => handler.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: arguments_ } });
function resultOf(response: Awaited<ReturnType<typeof invoke>>) {
  return response?.result as { content: [{ type: string; text: string }]; isError?: boolean };
}

describe("repository context through memory MCP", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "fusion-context-mcp-"));
    await mkdir(join(root, "src"));
    await mkdir(join(root, "src-other"));
    await writeFile(join(root, "src", "checkout.ts"), 'import { price } from "./price.js"; export function checkout() { return price(); }');
    await writeFile(join(root, "src", "price.ts"), 'export function price() { return 42; }');
    await writeFile(join(root, "src", "caller.ts"), 'import { checkout } from "./checkout.js"; export const call = checkout();');
    await writeFile(join(root, "src-other", "checkout.ts"), 'export const checkout = "not in scope";');
    await buildKnowledgeGraph({ projectRoot: root, discovery: { sourceRoots: ["src", "src-other"], markdownRoots: [] } });
  });
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it("registers the same tools in discovery and the built-in descriptor", async () => {
    expect(FUSION_MEMORY_MCP_TOOL_IDS).toEqual(MEMORY_MCP_TOOL_NAMES);
    const handler = new MemoryMcpHandler(createMemoryMcpBackends(root, null));
    const listed = await handler.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(listed?.result).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: tool, inputSchema: expect.objectContaining({ required: ["query", "scopes"] }) })]) });
  });

  it("returns real graph-ranked scoped paths and both import directions without source text", async () => {
    const handler = new MemoryMcpHandler(createMemoryMcpBackends(root, null));
    const result = resultOf(await invoke(handler, args));
    expect(result.isError).not.toBe(true);
    const bundle = JSON.parse(result.content[0].text).results[0];
    expect(bundle.files[0].path).toBe("src/checkout.ts");
    expect(bundle.files.map((file: { path: string }) => file.path).sort()).toEqual(["src/caller.ts", "src/checkout.ts", "src/price.ts"]);
    expect(bundle.files[0].symbols).toContainEqual(expect.objectContaining({ name: "checkout", line: 1 }));
    expect(result.content[0].text).not.toContain("return 42");
    expect(result.content[0].text).not.toContain("src-other");
  });

  it("reduces the map budget before serialization and retains required seeds", async () => {
    const handler = new MemoryMcpHandler(createMemoryMcpBackends(root, null), async () => ({ settings: { agentToolOutputMaxChars: 420 } }));
    const result = resultOf(await invoke(handler, { ...args, maxBytes: 8000 }));
    expect(result.isError).not.toBe(true);
    const body = JSON.parse(result.content[0].text);
    expect(body.truncated).toBe(false);
    expect(body.results[0].files[0].path).toBe("src/checkout.ts");
    expect(result.content[0].text.length).toBeLessThanOrEqual(420);
  });

  it("rejects bad arguments before backend execution", async () => {
    const backends = createMemoryMcpBackends(root, null);
    const call = vi.spyOn(backends, "graphRepositoryContext");
    const handler = new MemoryMcpHandler(backends);
    for (const [bad, field] of [[{ scopes: [] }, "scopes"], [{ scopes: ["../secret"] }, "scopes"], [{ scopes: ["/tmp"] }, "scopes"], [{ seedPaths: ["."] }, "seedPaths"], [{ maxBytes: 255 }, "maxBytes"], [{ maxFiles: 65 }, "maxFiles"], [{ query: "x".repeat(4097) }, "query"], [{ projectRoot: "/tmp" }, "projectRoot"]] as const) {
      expect((await invoke(handler, { ...args, ...bad }))?.error).toMatchObject({ code: -32602, message: "Invalid " + field });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("fails safely on missing artifacts, unmatched scopes, out-of-scope seeds, and tiny session caps", async () => {
    const handler = new MemoryMcpHandler(createMemoryMcpBackends(root, null));
    for (const invalid of [{ ...args, scopes: ["absent"] }, { ...args, seedPaths: ["src-other/checkout.ts"] }]) {
      const result = resultOf(await invoke(handler, invalid));
      expect(result.isError).toBe(true);
      expect(result.content[0].text).not.toContain("src-other");
    }
    const missing = new MemoryMcpHandler(createMemoryMcpBackends(join(root, "missing"), null));
    expect(resultOf(await invoke(missing, args)).isError).toBe(true);
    const tiny = new MemoryMcpHandler(createMemoryMcpBackends(root, null), async () => ({ settings: { agentToolOutputMaxChars: 1 } }));
    expect(resultOf(await invoke(tiny, args)).isError).toBe(true);
  });
});
