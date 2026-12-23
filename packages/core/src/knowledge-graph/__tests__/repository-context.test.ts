import { describe, expect, it } from "vitest";
import { buildRepositoryContext } from "../repository-context.js";
import { fileNodeId, symbolNodeId, edgeId, type GraphNode, type GraphEdge, type KnowledgeGraph } from "../graph-types.js";

const paths = ["src/checkout.ts", "src/tax.ts", "src/money.ts", "src/receipt.ts", "src/unrelated.ts", "restricted/internal.ts"];
const file = (path: string): GraphNode => ({ id: fileNodeId(path), kind: "file", name: path, owner: "file", ownerPath: path, source: { path, line: 1, column: 1 }, attributes: {} });
const symbol = (path: string, name: string, line: number): GraphNode => ({ id: symbolNodeId(path, name), kind: "symbol", name, owner: "file", ownerPath: path, source: { path, line, column: 1 }, attributes: { symbolKind: "function" } });
const edge = (from: string, to: string, provenance: GraphEdge["provenance"] = "extracted"): GraphEdge => ({ id: edgeId("imports", fileNodeId(from), fileNodeId(to)), kind: "imports", from: fileNodeId(from), to: fileNodeId(to), provenance, owner: "file", ownerPath: from, source: { path: from, line: 1, column: 1 }, attributes: {} });
const graph: KnowledgeGraph = { schemaVersion: 2, nodes: [...paths.map(file), symbol(paths[0]!, "calculateCheckout", 4), symbol(paths[1]!, "calculateTax", 9), symbol(paths[2]!, "roundCents", 7), symbol(paths[5]!, "calculateCheckout", 2)], edges: [edge(paths[0]!, paths[1]!), edge(paths[1]!, paths[2]!), edge(paths[3]!, paths[0]!), edge(paths[0]!, paths[4]!, "inferred"), edge(paths[0]!, paths[5]!)] };
const allowed = paths.slice(0, 5);

describe("task repository context", () => {
  it("prioritizes matching symbols, then extracted dependencies and reverse dependents", () => {
    const result = buildRepositoryContext(graph, { objective: "Fix checkout", allowedPaths: allowed });
    expect(result.files.map(item => item.path)).toEqual([paths[0], paths[3], paths[1], paths[2]]);
    expect(result.files[0]?.symbols).toEqual([{ name: "calculateCheckout", line: 4, kind: "function" }]);
    expect(result.files[0]?.relatedPaths).toEqual([paths[3], paths[1]]);
    expect(result.files.slice(1).every(item => item.reasons.includes("import-neighbor"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("restricted/");
    expect(JSON.stringify(result)).not.toContain("unrelated.ts");
  });
  it("is deterministic across graph ordering and does not mutate graph data", () => {
    const before = JSON.stringify(graph);
    const opts = { objective: "round cents checkout", allowedPaths: allowed };
    const result = buildRepositoryContext(graph, opts);
    const reversed = { ...graph, nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() };
    expect(buildRepositoryContext(reversed, opts)).toEqual(result);
    expect(JSON.stringify(graph)).toBe(before);
  });
  it("keeps explicit seeds first, refuses unknown/out-of-scope seeds and path traversal", () => {
    expect(buildRepositoryContext(graph, { objective: "checkout", allowedPaths: allowed, seedPaths: [paths[2]!], maxFiles: 1 }).files.map(item => item.path)).toEqual([paths[2]]);
    expect(() => buildRepositoryContext(graph, { objective: "checkout", allowedPaths: allowed, seedPaths: [paths[5]!] })).toThrow("indexed read scope");
    expect(() => buildRepositoryContext(graph, { objective: "checkout", allowedPaths: ["../private.ts"] })).toThrow();
  });
  it("enforces exact UTF-8 serialized output budgets and reports omitted candidates", () => {
    const result = buildRepositoryContext(graph, { objective: "checkout", allowedPaths: allowed, maxBytes: 256 });
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(256);
    expect(result.omittedFiles + result.files.length).toBe(4);
    expect(result.files.length).toBeGreaterThan(0);
    expect(() => buildRepositoryContext(graph, { objective: "checkout", allowedPaths: allowed, maxBytes: 255 })).toThrow();
    expect(() => buildRepositoryContext(graph, { objective: "checkout", allowedPaths: allowed, maxFiles: 1.1 })).toThrow();
  });
  it("does not hop through excluded files or invent matches", () => {
    const result = buildRepositoryContext(graph, { objective: "checkout", allowedPaths: [paths[0]!, paths[2]!] });
    expect(result.files.map(item => item.path)).toEqual([paths[0]]);
    expect(buildRepositoryContext(graph, { objective: "nonexistent", allowedPaths: allowed })).toEqual({ files: [], omittedFiles: 0 });
  });
  it("never emits partial seed sets when the byte budget cannot include all seeds", () => {
    const longPath = "src/" + "x".repeat(240) + ".ts";
    const large = { ...graph, nodes: [...graph.nodes, file(longPath)] };
    expect(() => buildRepositoryContext(large, { objective: "checkout", allowedPaths: [longPath], seedPaths: [longPath], maxBytes: 256 })).toThrow("Seed paths exceed byte budget");
  });
  it("reserves all required paths before optional metadata and bounds non-ASCII output", () => {
    const p = "src/checkout.ts";
    const q = "src/tax.ts";
    const unicodeGraph = { ...graph, nodes: [...graph.nodes, symbol(p, "é".repeat(150), 11)] };
    const result = buildRepositoryContext(unicodeGraph, { objective: "checkout", allowedPaths: allowed, seedPaths: [p, q], maxBytes: 256 });
    expect(result.files.map(item => item.path)).toEqual([p, q]);
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(256);
  });
});
