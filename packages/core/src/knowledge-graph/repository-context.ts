import { normalizeRelPath, type KnowledgeGraph, type GraphNode } from "./graph-types.js";

export interface RepositoryContextOptions {
  objective: string;
  /** Explicit read scope, not permission to edit. */
  allowedPaths: readonly string[];
  seedPaths?: readonly string[];
  maxFiles?: number;
  maxBytes?: number;
}

export interface ContextSymbol { name: string; line: number; kind: string }
export interface ContextFile {
  path: string;
  reasons: ("seed" | "keyword" | "import-neighbor")[];
  symbols: ContextSymbol[];
  relatedPaths: string[];
}
export interface RepositoryContextBundle {
  files: ContextFile[];
  omittedFiles: number;
}

const DEFAULT_MAX_BYTES = 8_000;
const STOP_WORDS = new Set(["a", "an", "the", "to", "in", "of", "for", "and", "or", "is", "on", "with", "fix", "add", "update", "implement"]);
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const words = (text: string): Set<string> => new Set(
  text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1 && !STOP_WORDS.has(word)),
);
const overlap = (terms: Set<string>, input: string): number => [...words(input)].filter(term => terms.has(term)).length;

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError("Invalid repository context budget");
  return n;
}

/**
 * FNXC:RepositoryContext 2026-12-19-19:24:
 * Supply task-specific, byte-bounded file and symbol references using the existing deterministic graph.
 * Explicit read scope is a hard boundary, including for import traversal. Inferred relations do not
 * count as source facts. No source text, model call, file access, or graph mutation occurs here.
 * Metadata is advisory: callers must read the current worktree and independently verify changes.
 */
export function buildRepositoryContext(graph: KnowledgeGraph, options: RepositoryContextOptions): RepositoryContextBundle {
  const maxFiles = boundedInteger(options.maxFiles, 20, 1, 64);
  const maxBytes = boundedInteger(options.maxBytes, DEFAULT_MAX_BYTES, 256, 64_000);
  if (typeof options.objective !== "string" || options.objective.length > 4_096) throw new RangeError("Invalid repository objective");
  if (options.allowedPaths.length > 50_000) throw new RangeError("Repository context scope too large");
  const allowed = new Set(options.allowedPaths.map(normalizeRelPath));
  const seeds = new Set((options.seedPaths ?? []).map(normalizeRelPath));
  if (seeds.size > maxFiles) throw new RangeError("Seed paths exceed file budget");
  const terms = new Set([...words(options.objective)].slice(0, 32));
  if (!terms.size && !seeds.size) throw new Error("Repository context needs an objective or seed path");

  const files = new Map<string, GraphNode>();
  const byId = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind !== "file" || !allowed.has(node.ownerPath)) continue;
    files.set(node.ownerPath, node);
    byId.set(node.id, node.ownerPath);
  }
  for (const seed of seeds) if (!files.has(seed)) throw new Error("Seed path is outside the indexed read scope");
  const symbols = new Map<string, GraphNode[]>();
  for (const node of graph.nodes) {
    if (node.kind !== "symbol" || !files.has(node.ownerPath)) continue;
    const entries = symbols.get(node.ownerPath) ?? [];
    entries.push(node);
    symbols.set(node.ownerPath, entries);
  }
  const links = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (edge.provenance !== "extracted" || (edge.kind !== "imports" && edge.kind !== "re-exports")) continue;
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to || from === to) continue;
    for (const [a, b] of [[from, to], [to, from]] as const) {
      const neighbors = links.get(a) ?? new Set<string>();
      neighbors.add(b);
      links.set(a, neighbors);
    }
  }
  const direct = new Map<string, number>();
  for (const path of files.keys()) {
    const pathScore = overlap(terms, path) * 8;
    const symbolScore = (symbols.get(path) ?? []).reduce((best, node) => Math.max(best, overlap(terms, node.name) * 12), 0);
    if (pathScore + symbolScore > 0) direct.set(path, pathScore + symbolScore);
  }
  const roots = [...new Set([...seeds, ...[...direct].sort((a, b) => b[1] - a[1] || compare(a[0], b[0])).slice(0, 16).map(([path]) => path)])];
  const distance = new Map(roots.map(path => [path, 0]));
  let frontier = roots;
  for (let depth = 1; depth <= 2 && frontier.length; depth++) {
    const next: string[] = [];
    for (const path of frontier) {
      for (const neighbor of links.get(path) ?? []) {
        if (distance.has(neighbor)) continue;
        distance.set(neighbor, depth);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  const rank = (path: string): number => (direct.get(path) ?? 0) + (distance.get(path) === 1 ? 16 : distance.get(path) === 2 ? 8 : 0);
  const ranked = [...new Set([...seeds, ...direct.keys(), ...distance.keys()])].sort((a, b) =>
    Number(seeds.has(b)) - Number(seeds.has(a)) || rank(b) - rank(a) || compare(a, b));
  function entryFor(path: string): ContextFile {
    const reasons: ContextFile["reasons"] = [];
    if (seeds.has(path)) reasons.push("seed");
    if (direct.has(path)) reasons.push("keyword");
    if ((distance.get(path) ?? 0) > 0) reasons.push("import-neighbor");
    const selectedSymbols = (symbols.get(path) ?? []).sort((a, b) =>
      overlap(terms, b.name) - overlap(terms, a.name) || a.source.line - b.source.line || compare(a.name, b.name))
      .slice(0, 8).map(node => ({ name: node.name, line: node.source.line, kind: node.attributes.symbolKind ?? "unknown" }));
    return { path, reasons, symbols: selectedSymbols, relatedPaths: [...(links.get(path) ?? [])].sort(compare).slice(0, 8) };
  }
  const required = ranked.filter(path => seeds.has(path)).map(entryFor);
  // Reserve every mandatory reference before enriching any seed with optional metadata.
  const result: RepositoryContextBundle = {
    files: required.map(entry => ({ ...entry, symbols: [], relatedPaths: [] })),
    omittedFiles: ranked.length - required.length,
  };
  const size = (): number => Buffer.byteLength(JSON.stringify(result), "utf8");
  if (size() > maxBytes) throw new RangeError("Seed paths exceed byte budget");
  function trim(entry: ContextFile): void {
    while (size() > maxBytes && entry.relatedPaths.length) entry.relatedPaths.pop();
    while (size() > maxBytes && entry.symbols.length) entry.symbols.pop();
  }
  for (const [index, entry] of required.entries()) {
    result.files[index] = entry;
    trim(entry);
  }
  for (const path of ranked) {
    if (result.files.length === maxFiles) break;
    if (seeds.has(path)) continue;
    const entry = entryFor(path);
    result.files.push(entry);
    result.omittedFiles--;
    // Prefer a smaller file reference over a broken/truncated JSON document.
    trim(entry);
    if (size() > maxBytes) {
      result.files.pop();
      result.omittedFiles++;
    }
  }
  return result;
}
