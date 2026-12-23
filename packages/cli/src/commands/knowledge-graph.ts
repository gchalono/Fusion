import {
  buildKnowledgeGraph,
  buildRepositoryContext,
  loadArtifacts,
  normalizeRelPath,
  resolveKnowledgeGraphDir,
  type ProjectSettings,
} from "@fusion/core";
import {
  asLocalProjectContext,
  closeProjectStore,
  createLocalStore,
  resolveProject,
  type ProjectContext,
} from "../project-context.js";
import { retryOnLock } from "../lock-retry.js";

export interface KnowledgeGraphBuildOptions {
  projectName?: string;
  force?: boolean;
  dir?: string;
  json?: boolean;
}

/**
 * FNXC:CliBoardMutation 2026-08-10-11:28:
 * The graph command resolves a project store solely to read its configured artifact directory.
 * Always close that store before returning or propagating an error so the FN-7739 handle-leak
 * class cannot keep a one-shot CLI process alive after a settings retry or graph build failure.
 */
export async function runKnowledgeGraphBuild(
  options: KnowledgeGraphBuildOptions = {},
): Promise<void> {
  let context: ProjectContext | undefined;

  try {
    try {
      context = await resolveProject(options.projectName);
    } catch {
      const store = await createLocalStore(process.cwd());
      context = asLocalProjectContext(store);
    }

    const activeContext = context;
    if (!activeContext) throw new Error("Knowledge graph project context was not resolved");

    const settings = await retryOnLock(
      () => activeContext.store.getSettings(),
      { id: "knowledge-graph-settings", action: "read settings" },
    ) as ProjectSettings;
    const graphDir = resolveKnowledgeGraphDir(
      activeContext.projectPath,
      options.dir ?? settings.knowledgeGraphDir,
    );
    const result = await buildKnowledgeGraph({
      projectRoot: activeContext.projectPath,
      graphDir,
      force: options.force,
    });
    const output = {
      ...result.stats,
      changed: result.changed,
      nodes: result.graph.nodes.length,
      edges: result.graph.edges.length,
    };

    if (options.json) {
      console.log(JSON.stringify(output));
      return;
    }

    const recovery = output.recoveryReason ? `; recovery=${output.recoveryReason}` : "";
    console.log(
      `Knowledge graph: ${output.nodes} nodes, ${output.edges} edges; ` +
      `parsed ${output.parsedFiles}, reused ${output.reusedFiles}, pruned ${output.prunedFiles}; ` +
      `synthesized imports ${output.synthesizedImportEdges}, derived modules ${output.derivedModuleCount}; ` +
      `changed=${output.changed}${recovery}`,
    );
  } finally {
    if (context) await closeProjectStore(context);
  }
}

export interface KnowledgeGraphContextOptions {
  projectName?: string;
  dir?: string;
  objective: string;
  scopes: string[];
  seedPaths?: string[];
  maxFiles?: number;
  maxBytes?: number;
}

export const KNOWLEDGE_GRAPH_CONTEXT_USAGE = "Usage: fn knowledge-graph context --query <objective> --scope <path> [--scope <path>] [--seed <path>] [--max-files <n>] [--max-bytes <n>] [--dir <path>]";

export function parseKnowledgeGraphContextArgs(args: readonly string[]): KnowledgeGraphContextOptions {
  const out: KnowledgeGraphContextOptions = { objective: "", scopes: [], seedPaths: [] };
  const singles = new Set<string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!flag || !value?.trim() || value.startsWith("--")) throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
    if (flag === "--scope") { out.scopes.push(value); continue; }
    if (flag === "--seed") { out.seedPaths!.push(value); continue; }
    if (singles.has(flag)) throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
    singles.add(flag);
    switch (flag) {
      case "--query": out.objective = value; break;
      case "--dir": out.dir = value; break;
      case "--max-files":
      case "--max-bytes": {
        if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
        if (flag === "--max-files") out.maxFiles = Number(value);
        else out.maxBytes = Number(value);
        break;
      }
      default: throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
    }
  }
  if (!out.objective.trim() || !out.scopes.length) throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
  return out;
}

/**
 * FNXC:RepositoryContext 2026-12-19-19:27:
 * The opt-in CLI reads an existing validated graph and returns only scoped context references.
 * Explicit scope is required even when the operator wants the entire graph (use .).
 * Missing/stale graph handling is not silently replaced by a build or a model request.
 */
export async function runKnowledgeGraphContext(options: KnowledgeGraphContextOptions): Promise<void> {
  if (!options.scopes.length) throw new Error(KNOWLEDGE_GRAPH_CONTEXT_USAGE);
  const scopes = options.scopes.map(scope => scope === "." ? "." : normalizeRelPath(scope));
  let context: ProjectContext | undefined;
  try {
    try {
      context = await resolveProject(options.projectName);
    } catch (error) {
      // Never fall back to a different project after an explicit selection fails.
      if (options.projectName) throw error;
      context = asLocalProjectContext(await createLocalStore(process.cwd()));
    }
    const activeContext = context;
    if (!activeContext) throw new Error("Knowledge graph project context was not resolved");
    const settings = await retryOnLock(() => activeContext.store.getSettings(), { id: "knowledge-graph-context-settings", action: "read settings" }) as ProjectSettings;
    const graphDir = resolveKnowledgeGraphDir(activeContext.projectPath, options.dir ?? settings.knowledgeGraphDir);
    const loaded = await loadArtifacts(graphDir);
    if (!loaded.ok) throw new Error("Knowledge graph unavailable: " + loaded.recoveryReason + ". Run fn knowledge-graph build first.");
    const allowedPaths = loaded.graph.nodes.filter(node => node.kind === "file" && scopes.some(scope => scope === "." || node.ownerPath === scope || node.ownerPath.startsWith(scope + "/"))).map(node => node.ownerPath);
    if (!allowedPaths.length) throw new Error("No indexed files match the explicit repository context scope");
    const bundle = buildRepositoryContext(loaded.graph, {
      objective: options.objective, allowedPaths, seedPaths: options.seedPaths,
      maxFiles: options.maxFiles, maxBytes: options.maxBytes,
    });
    console.log(JSON.stringify(bundle));
  } finally {
    if (context) await closeProjectStore(context);
  }
}
