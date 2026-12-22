import { beforeEach, describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
const select = vi.hoisted(() => vi.fn());
const close = vi.hoisted(() => vi.fn());
const resolve = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const settings = vi.hoisted(() => vi.fn());
vi.mock("@fusion/core", () => ({
  buildKnowledgeGraph: vi.fn(), loadArtifacts: load, buildRepositoryContext: select,
  resolveKnowledgeGraphDir: (root: string, dir?: string) => root + "/" + dir,
  normalizeRelPath: (path: string) => path.replace(/\/$/, ""),
}));
vi.mock("../project-context.js", () => ({ resolveProject: resolve, closeProjectStore: close, createLocalStore: create, asLocalProjectContext: vi.fn() }));
vi.mock("../lock-retry.js", () => ({ retryOnLock: (run: () => unknown) => run() }));
const { parseKnowledgeGraphContextArgs, runKnowledgeGraphContext } = await import("../commands/knowledge-graph.js");

describe("knowledge graph context CLI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.mockResolvedValue({ knowledgeGraphDir: ".graph" });
    resolve.mockResolvedValue({ projectPath: "/project", store: { getSettings: settings } });
    load.mockResolvedValue({ ok: true, graph: { nodes: ["src/a.ts", "src/b.ts", "src-more/c.ts"].map(ownerPath => ({kind:"file", ownerPath})), edges: [] } });
    select.mockReturnValue({ files: [], omittedFiles: 0 });
  });
  it("parses repeated scopes and seeds, and rejects missing/ambiguous options", () => {
    expect(parseKnowledgeGraphContextArgs(["--query", "checkout", "--scope", "src", "--scope", "tests", "--seed", "src/a.ts", "--max-bytes", "1000"])).toMatchObject({ objective: "checkout", scopes: ["src", "tests"], seedPaths: ["src/a.ts"], maxBytes: 1000 });
    for (const args of [["--query", "checkout"], ["--query", "checkout", "--scope"], ["--query", "checkout", "--scope", ".", "--query", "other"], ["--query", "checkout", "--scope", ".", "--max-bytes", "NaN"]]) expect(() => parseKnowledgeGraphContextArgs(args)).toThrow("Usage:");
  });
  it("restricts scope on component boundaries, loads the selected artifact and prints JSON", async () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await runKnowledgeGraphContext({ projectName: "demo", objective: "checkout", scopes: ["src"], dir: ".custom", maxBytes: 500 });
      expect(resolve).toHaveBeenCalledWith("demo");
      expect(load).toHaveBeenCalledWith("/project/.custom");
      expect(select).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ allowedPaths: ["src/a.ts", "src/b.ts"], maxBytes: 500 }));
      expect(JSON.parse(out.mock.calls[0]![0] as string)).toEqual({ files: [], omittedFiles: 0 });
      expect(close).toHaveBeenCalledTimes(1);
    } finally { out.mockRestore(); }
  });
  it("fails closed on missing artifacts, closes the project store and does not select", async () => {
    load.mockResolvedValueOnce({ ok: false, recoveryReason: "missing-artifact" });
    await expect(runKnowledgeGraphContext({ objective: "checkout", scopes: ["."] })).rejects.toThrow("build first");
    expect(select).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("does not substitute a different project after an explicit selection fails", async () => {
    resolve.mockRejectedValueOnce(new Error("unknown project"));
    await expect(runKnowledgeGraphContext({ objective: "checkout", scopes: ["."], projectName: "missing" })).rejects.toThrow("unknown project");
    expect(create).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });
});
