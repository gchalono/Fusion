/*! Portions of this file are translated from Aider (https://github.com/Aider-AI/aider, aider/repomap.py and aider/special.py), Copyright Paul Gauthier and contributors, @license Apache-2.0 (http://www.apache.org/licenses/LICENSE-2.0); modified (TypeScript port, own PageRank, parser-based tags, simplified rendering, ranking deviations). See THIRD_PARTY_NOTICES.md. */
/*
FNXC:AutonomousRunRepoMap 2026-12-21-02:45:
Operator requirement: inspect Aider's actual repomap.py, compare its symbol-reference graph and personalized PageRank ranking against Fusion's repository context, adapt useful components with proper attribution and licensing, and benchmark context relevance, token consumption and task completion.
Before this, `fn run` gave the planner an alphabetical list of up to 200 file paths plus manifests and the README: no symbols, no notion of which files matter for the assignment.
This module ports Aider's ranking (aider/repomap.py, Aider-AI/aider, Apache License 2.0, Copyright Paul Gauthier and contributors; see the NOTICE section below):
- every file is a graph node; for each identifier both defined and referenced, an edge referencer -> definer weighted by sqrt(reference count) times Aider's identifier multipliers (x10 mentioned in the assignment, x10 long snake/camel/kebab names, x0.1 private "_" names, x0.1 names defined in more than 5 files, x50 when the referencer is a file already in focus);
- personalized PageRank (alpha 0.85, as networkx.pagerank) biased toward files named in the assignment or whose path components match identifiers it mentions;
- each node's rank is distributed over its out-edges to (file, identifier) definitions, which are then emitted in rank order and fitted to a token budget by Aider's binary search (stop within 15% of the budget).
Tag extraction differs from Aider by design: instead of adding tree-sitter WASM grammars to the published package, it uses parsers Fusion already ships, following Aider's tags.scm queries: the TypeScript compiler (a runtime dependency) for JS/TS, and Python's own `ast` module (Python repositories already need an interpreter) for Python. Other languages contribute file names only.
Rendering is simplified from Aider's grep-ast TreeContext: each definition line, preceded by its enclosing class/namespace line.

NOTICE: Portions of this file are a translation of aider/repomap.py (get_ranked_tags, get_ranked_tags_map_uncached, to_tree) and aider/special.py (important files).
Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0); modifications: TypeScript port, own PageRank implementation, parser-based tag extraction, simplified rendering, stop-word filtering and definer personalization (see FNXC 02:56). License copy: licenses/aider-LICENSE.txt; see THIRD_PARTY_NOTICES.md.
*/
import { readFile, stat } from "node:fs/promises";
import { basename, extname, join, parse as parsePath, resolve as resolvePath } from "node:path";
import ts from "typescript";
import { workerPython } from "./sandbox.js";

export interface Tag {
  file: string;
  name: string;
  kind: "def" | "ref";
  /** 1-based line. */
  line: number;
  /** 1-based line of the enclosing class/namespace definition, for rendering. */
  parentLine?: number;
  /** A module-level value assignment: rendered as `name = …` so its value (possibly a secret) never reaches a prompt. */
  constant?: boolean;
}

export interface RankFocus {
  /** Files already in focus (Aider's chat files): boost what they reference, and leave them out of the map. */
  focusFiles?: Iterable<string>;
  /** Files named in the assignment. */
  mentionedFiles?: Iterable<string>;
  /** Identifiers named in the assignment. */
  mentionedIdents?: Iterable<string>;
  /**
   * Fusion deviation (see FNXC 02:56): also bias the teleport vector toward files that define a mentioned identifier (defined in at most 5 files).
   * Aider gets this focus from the files in its chat; at planning time `fn run` has none.
   */
  personalizeDefiners?: boolean;
}

export interface RankedEntry {
  file: string;
  /** Definition name; undefined for a file-only entry. */
  name?: string;
  line?: number;
  parentLine?: number;
  constant?: boolean;
  rank: number;
}

const JS_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

const isFunctionLike = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node);

/** Aider-style tags for TS/JS (typescript-tags.scm / javascript-tags.scm): declarations as defs; calls, `new` and type references as refs. */
export function extractJsTags(file: string, text: string): Tag[] {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : /\.(js|mjs|cjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  // FNXC:AutonomousRunRepoMap 2026-12-21-03:10: parent pointers are required by the named-function-expression rule (it checks node.parent); without them any such expression crashed the tagger.
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const tags: Tag[] = [];
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node, parentLine?: number) => {
    let childParent = parentLine;
    const def = (name: ts.Node | undefined, scope = false) => {
      if (!name || !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))) return;
      const line = lineOf(node);
      tags.push({ file, name: name.text, kind: "def", line, ...(parentLine ? { parentLine } : {}) });
      if (scope) childParent = line;
    };
    if (ts.isFunctionDeclaration(node) || ts.isEnumDeclaration(node) || ts.isTypeAliasDeclaration(node)) def(node.name);
    else if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isModuleDeclaration(node)) def(node.name, true);
    else if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isPropertySignature(node) && node.type && ts.isFunctionTypeNode(node.type)) def(node.name);
    else if (ts.isVariableDeclaration(node) && node.initializer && isFunctionLike(node.initializer)) def(node.name);
    // javascript-tags.scm assignment and pair definitions: obj.m = function, module.exports.x = () => {}, { key: () => {} }; class fields holding functions; accessors; named function expressions.
    // FNXC:AutonomousRunRepoMap 2026-12-21-03:15: review round 2: `module.exports = function createInstance() {}` and `exports.default = () => {}` must not define "exports"/"default" (every CommonJS module would share that name); the function's own name is used, or nothing.
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isFunctionLike(node.right) && (ts.isPropertyAccessExpression(node.left) || ts.isIdentifier(node.left))) {
      const target = node.left.getText(source).replace(/\s+/g, "");
      if (/^(module\.exports|exports)(\.default)?$/.test(target)) def((node.right as ts.FunctionExpression | ts.ClassExpression).name);
      else def(ts.isPropertyAccessExpression(node.left) ? node.left.name : node.left);
    }
    else if ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && node.initializer && isFunctionLike(node.initializer)) def(node.name);
    else if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) def(node.name);
    else if (ts.isFunctionExpression(node) && node.name && !(ts.isVariableDeclaration(node.parent) || ts.isBinaryExpression(node.parent) || ts.isPropertyAssignment(node.parent) || ts.isPropertyDeclaration(node.parent))) def(node.name);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
      if (name && ts.isIdentifier(name)) tags.push({ file, name: name.text, kind: "ref", line: lineOf(node) });
    } else if (ts.isNewExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
      if (name && ts.isIdentifier(name)) tags.push({ file, name: name.text, kind: "ref", line: lineOf(node) });
    } else if (ts.isTypeReferenceNode(node)) {
      const name = ts.isIdentifier(node.typeName) ? node.typeName : node.typeName.right;
      tags.push({ file, name: name.text, kind: "ref", line: lineOf(node) });
    } else if (ts.isHeritageClause(node)) {
      for (const type of node.types) if (ts.isIdentifier(type.expression)) tags.push({ file, name: type.expression.text, kind: "ref", line: lineOf(type) });
    }
    ts.forEachChild(node, (child) => visit(child, childParent));
  };
  visit(source);
  return tags;
}

/*
FNXC:AutonomousRunRepoMap 2026-12-21-02:45:
Python tags follow Aider's python-tags.scm: module-level constant assignments, classes and functions (any depth) are definitions; calls by name or attribute are references.
One isolated interpreter run (python3 -I) parses every file; files that do not parse contribute nothing.
*/
const PYTHON_TAGS = String.raw`
import ast, json, sys
out = []
for index, path in enumerate(json.load(open(sys.argv[1], encoding="utf-8"))):
    tags = []
    try:
        tree = ast.parse(open(path, encoding="utf-8", errors="replace").read(), filename=path)
    except Exception:
        continue
    try:
        for stmt in tree.body:
            if isinstance(stmt, (ast.Assign, ast.AnnAssign)):
                for target in (stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]):
                    if isinstance(target, ast.Name):
                        tags.append([target.id, "def", stmt.lineno, None, 1])
        # Explicit stack instead of recursion: deeply nested generated code cannot overflow the C stack (Python <= 3.10).
        stack = [(child, None) for child in reversed(list(ast.iter_child_nodes(tree)))]
        while stack:
            child, parent = stack.pop()
            scope = parent
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                tags.append([child.name, "def", child.lineno, parent, 0])
                if isinstance(child, ast.ClassDef):
                    scope = child.lineno
            elif isinstance(child, ast.Call):
                f = child.func
                name = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
                if name:
                    tags.append([name, "ref", child.lineno, None, 0])
            stack.extend((grandchild, scope) for grandchild in reversed(list(ast.iter_child_nodes(child))))
    except (RecursionError, MemoryError):
        continue
    out.append([index, tags])
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"))
`;

/*
FNXC:AutonomousRunRepoMap 2026-12-21-03:06:
Review fixes: paths are resolved before the interpreter runs from its scratch directory and results are mapped back by index (a relative or unnormalized run directory used to drop every Python tag); one unparseable, too deep or oversized file no longer loses the tags of all others.
*/
export async function extractPythonTags(dir: string, files: string[], python = "python3"): Promise<Tag[]> {
  if (!files.length || !["python3", "/usr/bin/python3"].includes(python)) return [];
  const root = resolvePath(dir);
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const scratch = await mkdtemp(join(tmpdir(), "fusion-repomap-"));
  try {
    const listPath = join(scratch, "files.json");
    await writeFile(listPath, JSON.stringify(files.map((f) => join(root, f))));
    // Results go through a file: process output is capped at 20k characters.
    const outPath = join(scratch, "tags.json");
    const result = await workerPython(["-c", PYTHON_TAGS, listPath, outPath], scratch, [root]);
    if (result.exitCode !== 0) return [];
    const parsed = JSON.parse(await readFile(outPath, "utf8")) as Array<[number, Array<[string, "def" | "ref", number, number | null, number]>]>;
    return parsed.flatMap(([index, tags]) => tags.map(([name, kind, line, parentLine, constant]) => ({ file: files[index]!, name, kind, line, ...(parentLine ? { parentLine } : {}), ...(constant ? { constant: true } : {}) })));
  } catch {
    return [];
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function extractTags(dir: string, files: readonly string[], options: { python?: string; maxFileBytes?: number } = {}): Promise<Tag[]> {
  const tags: Tag[] = [];
  const maxBytes = options.maxFileBytes ?? 400_000;
  const size = async (file: string) => (await stat(join(dir, file)).catch(() => undefined))?.size ?? Infinity;
  for (const file of files.filter((f) => JS_EXT.has(extname(f)) && !/\.min\.js$|\.d\.[mc]?ts$/.test(f))) {
    if ((await size(file)) > maxBytes) continue;
    const text = await readFile(join(dir, file), "utf8").catch(() => "");
    // FNXC:AutonomousRunRepoMap 2026-12-21-03:10: one file the tagger cannot handle loses only its own tags, never the whole map (same rule as the Python extractor).
    if (text) {
      try {
        tags.push(...extractJsTags(file, text));
      } catch {
        continue;
      }
    }
  }
  const python: string[] = [];
  for (const file of files.filter((f) => f.endsWith(".py"))) if ((await size(file)) <= maxBytes) python.push(file);
  tags.push(...(await extractPythonTags(dir, python, options.python)));
  return tags;
}

/**
 * Weighted personalized PageRank, as networkx.pagerank on a MultiDiGraph: parallel edges' weights add, each node's out-weights are normalized,
 * dangling nodes redistribute by the personalization vector, power iteration until the L1 change is below N * tol.
 */
export function pageRank(nodes: readonly string[], edges: ReadonlyArray<{ from: string; to: string; weight: number }>, personalization?: ReadonlyMap<string, number>, alpha = 0.85, maxIter = 100, tol = 1e-6): Map<string, number> {
  const n = nodes.length;
  const rank = new Map<string, number>();
  if (n === 0) return rank;
  const out = new Map<string, Map<string, number>>();
  for (const { from, to, weight } of edges) {
    const targets = out.get(from) ?? new Map<string, number>();
    targets.set(to, (targets.get(to) ?? 0) + weight);
    out.set(from, targets);
  }
  const outSum = new Map<string, number>([...out].map(([from, targets]) => [from, [...targets.values()].reduce((a, b) => a + b, 0)]));
  const pSum = personalization ? [...personalization.values()].reduce((a, b) => a + b, 0) : 0;
  const p = (node: string) => (pSum > 0 ? (personalization!.get(node) ?? 0) / pSum : 1 / n);
  const dangling = nodes.filter((node) => !(outSum.get(node) ?? 0));
  let x = new Map<string, number>(nodes.map((node) => [node, 1 / n]));
  for (let iter = 0; iter < maxIter; iter++) {
    const next = new Map<string, number>(nodes.map((node) => [node, 0]));
    const danglingSum = alpha * dangling.reduce((sum, node) => sum + x.get(node)!, 0);
    for (const [from, targets] of out) {
      const total = outSum.get(from)!;
      for (const [to, weight] of targets) next.set(to, next.get(to)! + (alpha * x.get(from)! * weight) / total);
    }
    for (const node of nodes) next.set(node, next.get(node)! + danglingSum * p(node) + (1 - alpha) * p(node));
    const err = nodes.reduce((sum, node) => sum + Math.abs(next.get(node)! - x.get(node)!), 0);
    x = next;
    if (err < n * tol) break;
  }
  for (const [node, value] of x) rank.set(node, value);
  return rank;
}

const MAX_DEFINERS = 50;

/** Port of Aider's RepoMap.get_ranked_tags: rank (file, identifier) definitions by personalized PageRank over the reference graph. */
export function rankTags(files: readonly string[], tags: readonly Tag[], focus: RankFocus = {}): RankedEntry[] {
  const focusFiles = new Set(focus.focusFiles ?? []);
  const mentionedFiles = new Set(focus.mentionedFiles ?? []);
  const mentionedIdents = new Set(focus.mentionedIdents ?? []);
  const defines = new Map<string, Set<string>>();
  const definitions = new Map<string, Tag[]>();
  let references = new Map<string, string[]>();
  const personalization = new Map<string, number>();
  const sorted = [...new Set(files)].sort();
  const personalize = sorted.length ? 100 / sorted.length : 0;
  for (const file of sorted) {
    let pers = 0;
    if (focusFiles.has(file)) pers += personalize;
    if (mentionedFiles.has(file)) pers = Math.max(pers, personalize);
    const { name: stem, base } = parsePath(file);
    const components = new Set([...file.split("/"), base, stem]);
    if ([...components].some((c) => mentionedIdents.has(c))) pers += personalize;
    if (pers > 0) personalization.set(file, pers);
  }
  const known = new Set(sorted);
  for (const tag of tags) {
    if (!known.has(tag.file)) continue;
    if (tag.kind === "def") {
      (defines.get(tag.name) ?? defines.set(tag.name, new Set()).get(tag.name)!).add(tag.file);
      const key = `${tag.file}\0${tag.name}`;
      (definitions.get(key) ?? definitions.set(key, []).get(key)!).push(tag);
    } else {
      (references.get(tag.name) ?? references.set(tag.name, []).get(tag.name)!).push(tag.file);
    }
  }
  if (focus.personalizeDefiners && personalize > 0) {
    for (const ident of mentionedIdents) {
      const definers = defines.get(ident);
      if (!definers || definers.size > 5) continue;
      for (const file of definers) personalization.set(file, (personalization.get(file) ?? 0) + personalize);
    }
  }
  if (references.size === 0) references = new Map([...defines].map(([k, v]) => [k, [...v]]));
  const edges: Array<{ from: string; to: string; weight: number; ident: string }> = [];
  for (const [ident, definers] of defines) {
    // FNXC:AutonomousRunRepoMap 2026-12-21-03:10: an identifier skipped for having more than MAX_DEFINERS definers is treated as unreferenced (self-edges), so its definitions stay in the map instead of vanishing.
    if (references.has(ident) && definers.size <= MAX_DEFINERS) continue;
    for (const definer of definers) edges.push({ from: definer, to: definer, weight: 0.1, ident });
  }
  for (const [ident, refs] of references) {
    const definers = defines.get(ident);
    if (!definers) continue;
    // FNXC:AutonomousRunRepoMap 2026-12-21-03:06: deviation from Aider (review finding): an identifier defined in more than 50 files (__init__, render, get) would add referencers x definers edges (25M at 5k files); it carries almost no signal at Aider's x0.1 weight, so it is skipped.
    if (definers.size > MAX_DEFINERS) continue;
    let mul = 1;
    const isSnake = ident.includes("_") && /[a-zA-Z]/.test(ident);
    const isKebab = ident.includes("-") && /[a-zA-Z]/.test(ident);
    const isCamel = /[A-Z]/.test(ident) && /[a-z]/.test(ident);
    if (mentionedIdents.has(ident)) mul *= 10;
    if ((isSnake || isKebab || isCamel) && ident.length >= 8) mul *= 10;
    if (ident.startsWith("_")) mul *= 0.1;
    if (definers.size > 5) mul *= 0.1;
    const counts = new Map<string, number>();
    for (const r of refs) counts.set(r, (counts.get(r) ?? 0) + 1);
    for (const [referencer, numRefs] of counts) {
      for (const definer of definers) {
        const useMul = focusFiles.has(referencer) ? mul * 50 : mul;
        edges.push({ from: referencer, to: definer, weight: useMul * Math.sqrt(numRefs), ident });
      }
    }
  }
  const nodeSet = new Set<string>();
  for (const e of edges) { nodeSet.add(e.from); nodeSet.add(e.to); }
  const graphNodes = [...nodeSet].sort();
  const pers = new Map([...personalization].filter(([file]) => nodeSet.has(file)));
  const ranked = pageRank(graphNodes, edges, pers.size ? pers : undefined);
  // Distribute each node's rank across its out-edges to (definer, identifier).
  const outTotal = new Map<string, number>();
  for (const e of edges) outTotal.set(e.from, (outTotal.get(e.from) ?? 0) + e.weight);
  const defRank = new Map<string, number>();
  for (const e of edges) {
    const key = `${e.to}\0${e.ident}`;
    defRank.set(key, (defRank.get(key) ?? 0) + (ranked.get(e.from)! * e.weight) / outTotal.get(e.from)!);
  }
  const entries: RankedEntry[] = [];
  const orderedDefs = [...defRank].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
  for (const [key, rank] of orderedDefs) {
    const [file, name] = key.split("\0") as [string, string];
    if (focusFiles.has(file)) continue;
    for (const tag of definitions.get(key) ?? []) entries.push({ file, name, line: tag.line, ...(tag.parentLine ? { parentLine: tag.parentLine } : {}), ...(tag.constant ? { constant: true } : {}), rank });
  }
  const included = new Set(entries.map((e) => e.file));
  const topFiles = [...ranked].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  for (const [file, rank] of topFiles) {
    if (!included.has(file) && !focusFiles.has(file)) {
      entries.push({ file, rank });
      included.add(file);
    }
  }
  for (const file of sorted) if (!included.has(file) && !focusFiles.has(file)) entries.push({ file, rank: 0 });
  return entries;
}

/** Root-level files Aider's special.py treats as important (README, manifests, CI and tooling config), listed first. */
const IMPORTANT = /^(readme|contributing|changelog|license|copying|notice)(\.\w+)?$|^(package\.json|pyproject\.toml|setup\.py|setup\.cfg|requirements\.txt|pipfile|go\.mod|cargo\.toml|gemfile|pom\.xml|build\.gradle|makefile|dockerfile|docker-compose\.ya?ml|tsconfig\.json|tox\.ini|pytest\.ini|\.github\/workflows\/.+\.ya?ml)$/i;
/*
FNXC:AutonomousRunRepoMap 2026-12-21-03:06:
Deviation from Aider: important files are listed first (Aider's list is effectively unused because every other file is appended), and the list is a short subset of special.py (no .env or credential files).
*/
export function importantFiles(files: readonly string[]): string[] {
  return files.filter((f) => IMPORTANT.test(f));
}

/** Rough token estimate (4 characters per token); good enough to fit a budget. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/** Module constants are definitions; show their names, not their values (a SECRET_KEY = "..." line should not be copied into prompts and run files). */
const redactConstant = (line: string) => line.replace(/^(\s*[A-Z][A-Z0-9_]*\s*(:[^=]+)?=)(?!=).*/, "$1 …");
// FNXC:AutonomousRunRepoMap 2026-12-21-03:15: review round 2: any module-level assignment the parser tagged (api_key = "sk-…", any case) is shown without its value; the ALL-CAPS regex above remains only as a fallback for untagged lines.
const redactAssignment = (line: string) => line.replace(/^([^=]*?[^=!<>:]=)(?!=).*/, "$1 …");

/** Port of Aider's to_tree, simplified: per file, each definition line preceded by its enclosing scope line; lines cut at 100 characters. */
export function renderEntries(entries: readonly RankedEntry[], readLines: (file: string) => string[] | undefined): string {
  const byFile = new Map<string, Set<number>>();
  const constants = new Set<string>();
  const order: string[] = [];
  for (const entry of entries) {
    if (entry.constant && entry.line) constants.add(`${entry.file}\0${entry.line}`);
    if (!byFile.has(entry.file)) {
      byFile.set(entry.file, new Set());
      order.push(entry.file);
    }
    if (entry.line) {
      if (entry.parentLine) byFile.get(entry.file)!.add(entry.parentLine);
      byFile.get(entry.file)!.add(entry.line);
    }
  }
  let output = "";
  for (const file of order.sort()) {
    const lines = [...byFile.get(file)!].sort((a, b) => a - b);
    const source = lines.length ? readLines(file) : undefined;
    if (!lines.length || !source) {
      output += `\n${file}\n`;
      continue;
    }
    output += `\n${file}:\n`;
    let last = 0;
    for (const line of lines) {
      if (line > last + 1) output += "⋮\n";
      const text = (source[line - 1] ?? "").replace(/\r$/, "");
      output += `│${(constants.has(`${file}\0${line}`) ? redactAssignment(text) : redactConstant(text)).slice(0, 100)}\n`;
      last = line;
    }
    if (last < source.length) output += "⋮\n";
  }
  return output;
}

/** Port of Aider's get_ranked_tags_map_uncached: binary-search the number of ranked entries whose rendering fits the budget (accept within 15%). */
export function fitToBudget(entries: readonly RankedEntry[], maxTokens: number, readLines: (file: string) => string[] | undefined): { map: string; tokens: number; entries: number } {
  let lower = 0;
  let upper = entries.length;
  let best = { map: "", tokens: 0, entries: 0 };
  let middle = Math.min(Math.floor(maxTokens / 25), entries.length);
  while (lower <= upper) {
    const map = renderEntries(entries.slice(0, middle), readLines);
    const tokens = estimateTokens(map);
    const pctErr = Math.abs(tokens - maxTokens) / maxTokens;
    if ((tokens <= maxTokens && tokens > best.tokens) || pctErr < 0.15) {
      best = { map, tokens, entries: middle };
      if (pctErr < 0.15) break;
    }
    if (tokens < maxTokens) lower = middle + 1;
    else upper = middle - 1;
    middle = Math.floor((lower + upper) / 2);
  }
  return best;
}

/*
FNXC:AutonomousRunRepoMap 2026-12-21-02:56:
Benchmark finding (61 fix commits from click, httpx, attrs, axios plus the parse assignment): with Aider's ranking alone the file each fix changed ranked at median position 19, because without chat files the graph favours generally popular code (echo, compat helpers, test utilities).
Two deviations, each measured against the faithful ranking (`aiderOnly`), are applied by default:
- the assignment's identifiers are filtered: English stop-words and words of 2 or fewer letters are not identifiers (Aider counts every word, so "name" or "for" multiply weights);
- files defining a mentioned identifier get teleport bias (personalizeDefiners).
*/
const STOP_WORDS = new Set("the a an and or but if then else when while for to of in on at by with from as is are was were be been being it its this that these those not no do does did has have had can could should would will may might must shall into out over under up down only also more most less than so such via per after before about all any each every some new add fix fixed fixes bug issue use used using make makes made allow allows when where which who what why how".split(" "));

/** Identifiers and file paths the assignment mentions (Aider's get_ident_mentions / get_file_mentions, simplified, with stop-words removed). */
export function mentionsFrom(text: string, files: readonly string[]): { idents: Set<string>; files: Set<string> } {
  const idents = new Set((text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((w) => w.length > 2 && !STOP_WORDS.has(w.toLowerCase())));
  const words = new Set(text.split(/[\s`'"()[\]{},;:]+/).map((w) => w.replace(/[.!?]+$/, "")));
  const mentioned = new Set(files.filter((f) => words.has(f) || (basename(f).length > 3 && words.has(basename(f)) && files.filter((g) => basename(g) === basename(f)).length === 1)));
  return { idents, files: mentioned };
}

/** Deterministic bounded map quality counters; never an approval signal. */
export interface RepoMapDiagnostics {
  /** Input file paths supplied by the independently bounded repo walker. */
  inputFiles: number;
  uniqueFiles: number;
  rankedFiles: number;
  includedEntries: number;
  totalEntries: number;
  truncatedByBudget: boolean;
  tokenBudget: number;
  tokenCount: number;
}

export interface RepoMap {
  map: string;
  tokens: number;
  /** Files in rank order (important files first, then by definition rank), before budget truncation. */
  rankedFiles: string[];
  /** Files in pure graph-rank order, without the important-files prefix (for relevance measurement). */
  graphRankedFiles: string[];
  tagCount: number;
  seconds: number;
  diagnostics: RepoMapDiagnostics;
}

/** Build the ranked, budgeted repository map for an assignment. */
export async function buildRepoMap(dir: string, files: readonly string[], task: string, options: { maxTokens?: number; python?: string; aiderOnly?: boolean } = {}): Promise<RepoMap> {
  const started = Date.now();
  const tags = await extractTags(dir, files, { python: options.python });
  const mentions = options.aiderOnly ? { idents: new Set(task.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []), files: mentionsFrom(task, files).files } : mentionsFrom(task, files);
  const ranked = rankTags(files, tags, { mentionedFiles: mentions.files, mentionedIdents: mentions.idents, personalizeDefiners: !options.aiderOnly });
  const withDefs = new Set(ranked.filter((e) => e.name).map((e) => e.file));
  const special = new Set(importantFiles(files).filter((f) => !withDefs.has(f)));
  const entries = [...[...special].map((file) => ({ file, rank: Infinity })), ...ranked.filter((e) => !special.has(e.file) || e.name)];
  const cache = new Map<string, string[] | undefined>();
  const { readFileSync } = await import("node:fs");
  const readLines = (file: string) => {
    if (!cache.has(file)) {
      try {
        cache.set(file, readFileSync(join(dir, file), "utf8").split("\n"));
      } catch {
        cache.set(file, undefined);
      }
    }
    return cache.get(file);
  };
  const fitted = fitToBudget(entries, options.maxTokens ?? 1024, readLines);
  const order = (list: readonly RankedEntry[]) => { const out: string[] = []; const seen = new Set<string>(); for (const e of list) if (!seen.has(e.file)) { seen.add(e.file); out.push(e.file); } return out; };
  const rankedFiles = order(entries);
  const tokenBudget = options.maxTokens ?? 1024;
  return {
    map: fitted.map, tokens: fitted.tokens, rankedFiles, graphRankedFiles: order(ranked),
    tagCount: tags.length, seconds: (Date.now() - started) / 1000,
    diagnostics: {
      inputFiles: files.length, uniqueFiles: new Set(files).size,
      rankedFiles: rankedFiles.length, includedEntries: fitted.entries,
      totalEntries: entries.length, truncatedByBudget: fitted.entries < entries.length,
      tokenBudget, tokenCount: fitted.tokens + 100,
    },
  };
}
