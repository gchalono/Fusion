/**
 * FNXC:AutonomousRunDelivery 2026-12-21-21:56:
 * Operator-owned policy for a pre-screened source checkout. The complete base must be approved
 * for worker access. No partial checkout or guessed policy. Only named additions and edits are deliverable.
 */
import { objectsDirOf, withPrivateGit, type Workspace, type PrivateGit } from "./workspace.js";
import { assertExpansion, isProtectedPath, type ScopeExpansion } from "./scope-policy.js";

export interface SourceScope {
  task: string;
  baseCommit: string;
  baseFiles: string[];
  checks?: import("./behavior-evidence.js").BehaviorCheck[];
  changes: Record<string, "A" | "M">;
  /**
   * FNXC:AutonomousRunScope 2026-12-23-09:44:
   * Optional operator envelope for controlled expansion (scope-policy.ts). Absent means the explicit `changes` map is the whole authorization, exactly as before.
   */
  expansion?: ScopeExpansion;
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
        || isProtectedPath(path)) {
      throw new Error("invalid delivery authorization for " + path);
    }
  }
  assertExpansion(scope.expansion);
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

/**
 * FNXC:AutonomousRunScope 2026-12-23-07:45:
 * Operator directive after M1 live run 51277139284 (reviewer approved, then the approval gate refused "unauthorized change, copy or mode at src/service.js"): a file-scope violation must reach the coder as a recoverable repair right after the coder turn, before verification and review, instead of surfacing only at approval.
 * So the per-file rules of the delivery gate live here once and report every violation with its kind; checkSourceTree keeps refusing at approval, commit and the delivery clone with exactly its previous messages and order.
 */
export type ScopeViolationKind = "unauthorized-path" | "wrong-action" | "mode" | "copy" | "deleted" | "binary";
export interface ScopeViolation { path: string; kind: ScopeViolationKind }

type Entries = Map<string, string>;

/** Every violation of `scope` by candidate `files` against `base`, in tree order (deletions first), plus the count of authorized changed files. */
async function treeViolations(g: PrivateGit, scope: SourceScope, base: Entries, files: Entries): Promise<{ violations: ScopeViolation[]; changed: number }> {
  const violations: ScopeViolation[] = [];
  for (const path of base.keys()) if (!files.has(path)) violations.push({ path, kind: "deleted" });
  const original = new Set([...base.values()].map(v => v.slice(7)));
  let changed = 0;
  for (const [path, entry] of files) {
    const old = base.get(path);
    if (old === entry) continue;
    const kind: ScopeViolationKind | undefined = !Object.hasOwn(scope.changes, path) ? "unauthorized-path"
      : scope.changes[path] !== (old ? "M" : "A") ? "wrong-action"
      : entry.slice(0, 6) !== (old?.slice(0, 6) ?? "100644") ? "mode"
      : original.has(entry.slice(7)) ? "copy" : undefined;
    if (kind) { violations.push({ path, kind }); continue; }
    const blob = await g.run(["cat-file", "blob", entry.slice(7)], 4 * 1024 * 1024);
    if (blob.exitCode !== 0 || blob.output.startsWith("[... ") || /[\0\uFFFD]/.test(blob.output)) { violations.push({ path, kind: "binary" }); continue; }
    changed++;
  }
  return { violations, changed };
}

async function authorizedBase(g: PrivateGit, ws: Workspace, scope: SourceScope): Promise<Entries> {
  const base = await entries(g, ws.baseCommit);
  const allowed = new Set(scope.baseFiles);
  if (allowed.size !== base.size || [...base.keys()].some(p => !allowed.has(p))) throw new Error("base contains unauthorized files");
  return base;
}

export async function checkSourceTree(ws: Workspace, scope: SourceScope, revision?: string): Promise<string> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async g => {
    const base = await authorizedBase(g, ws, scope);
    if (!revision) return ws.baseCommit;
    const tree = await g.ok(["rev-parse", "--verify", revision + "^{tree}"]);
    const { violations, changed } = await treeViolations(g, scope, base, await entries(g, tree));
    if (violations.some(v => v.kind === "deleted")) throw new Error("deletion or rename denied");
    const first = violations[0];
    if (first) throw new Error(first.kind === "binary" ? "unsupported binary or oversized file" : "unauthorized change, copy or mode at " + first.path);
    if (!changed) throw new Error("no authorized change to review");
    return tree;
  });
}

/**
 * FNXC:AutonomousRunScope 2026-12-23-07:45:
 * The post-coder-turn scope check: every violation of the current work tree (tracked, untracked and indirectly created files, staged exactly as approval stages them), so the coder can be told each offending path and its kind.
 * Empty means the tree passes the scope rules (a tree with no change at all is left to the existing no-change handling). Unsafe entries and an unauthorized base still throw, as at approval.
 */
export async function sourceScopeViolations(ws: Workspace, scope: SourceScope, tree: string): Promise<ScopeViolation[]> {
  return withPrivateGit(objectsDirOf(ws), ws.dir, ws.baseCommit, async g => {
    const base = await authorizedBase(g, ws, scope);
    return (await treeViolations(g, scope, base, await entries(g, await g.ok(["rev-parse", "--verify", tree + "^{tree}"])))).violations;
  });
}
