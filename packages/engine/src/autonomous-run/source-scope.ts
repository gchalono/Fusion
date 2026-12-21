/**
 * FNXC:AutonomousRunDelivery 2026-12-21-21:56:
 * Operator-owned policy for a pre-screened source checkout. The complete base must be approved
 * for worker access. No partial checkout or guessed policy. Only named additions and edits are deliverable.
 */
import { isGeneratedArtifact, objectsDirOf, withPrivateGit, type Workspace, type PrivateGit } from "./workspace.js";

export interface SourceScope {
  task: string;
  baseCommit: string;
  baseFiles: string[];
  checks?: import("./behavior-evidence.js").BehaviorCheck[];
  changes: Record<string, "A" | "M">;
}

function validPath(path: string): boolean {
  return typeof path === "string" && /^[A-Za-z0-9._@+/-]+$/.test(path) &&
    path.split("/").every(s => s && s !== "." && s !== ".." && s.toLowerCase() !== ".git");
}

export function assertScope(scope: SourceScope | undefined, ws: Workspace, task: string): asserts scope is SourceScope {
  if (!scope || scope.task !== task || !task.trim() || scope.baseCommit !== ws.baseCommit ||
      !/^[a-f0-9]{40}$/.test(scope.baseCommit) || !Array.isArray(scope.baseFiles) ||
      !scope.baseFiles.every(validPath) || !scope.changes || typeof scope.changes !== "object" ||
      !Object.keys(scope.changes).length) throw new Error("missing or mismatched operator source scope");
  for (const [path, action] of Object.entries(scope.changes)) {
    if (!validPath(path) || !["A","M"].includes(action) || (action === "M") !== scope.baseFiles.includes(path)
        || isGeneratedArtifact(path) || /(^|\/)(\.github|\.circleci|\.gitlab-ci\.yml|\.gitattributes|\.gitmodules|Jenkinsfile|azure-pipelines\.yml)(\/|$)/i.test(path)) {
      throw new Error("invalid delivery authorization for " + path);
    }
  }
}

// The accepted path alphabet is ASCII only. Invalid UTF-8, split multibyte sequences,
// control characters, quoted output, partial records and truncated listings are all rejected.
async function entries(g: PrivateGit, rev: string) {
  const result = await g.run(["ls-tree","-r","-z","--full-tree",rev], 16 * 1024 * 1024);
  if (result.exitCode !== 0 || (result.output && !result.output.endsWith("\0"))) throw new Error("cannot enumerate source tree");
  const files = new Map<string,string>();
  for (const record of result.output.split("\0").slice(0,-1)) {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)$/.exec(record);
    if (!match || !validPath(match[3]!) || files.has(match[3]!)) throw new Error("unsafe tree entry or unsupported file type");
    files.set(match[3]!, match[1] + " " + match[2]);
  }
  return files;
}

export async function checkSourceTree(ws: Workspace, scope: SourceScope, revision?: string): Promise<string> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async g => {
    const base = await entries(g, ws.baseCommit);
    const allowed = new Set(scope.baseFiles);
    if (allowed.size !== base.size || [...base.keys()].some(p => !allowed.has(p))) throw new Error("base contains unauthorized files");
    if (!revision) return ws.baseCommit;
    const tree = await g.ok(["rev-parse", "--verify", revision + "^{tree}"]);
    const files = await entries(g,tree);
    const original = new Set([...base.values()].map(v => v.slice(7)));
    for (const path of base.keys()) if (!files.has(path)) throw new Error("deletion or rename denied");
    let changed = 0;
    for (const [path, entry] of files) {
      const old = base.get(path);
      if (old === entry) continue;
      if (!Object.hasOwn(scope.changes,path) || scope.changes[path] !== (old ? "M" : "A") ||
          entry.slice(0,6) !== (old?.slice(0,6) ?? "100644") || original.has(entry.slice(7))) {
        throw new Error("unauthorized change, copy or mode at " + path);
      }
      const blob = await g.run(["cat-file", "blob", entry.slice(7)], 4 * 1024 * 1024);
      if (blob.exitCode !== 0 || blob.output.startsWith("[... ") || /[\0\uFFFD]/.test(blob.output)) throw new Error("unsupported binary or oversized file");
      changed++;
    }
    if (!changed) throw new Error("no authorized change to review");
    return tree;
  });
}
