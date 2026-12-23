/**
 * FNXC:AutonomousRunScope 2026-12-23-09:44:
 * Operator-bounded scope expansion (Claude-2 architecture assignment, priorities 2 and 3).
 * The operator's `changes` map stays the explicit authorization. An optional `expansion` envelope names where the controller may grant additional files that implementation proves necessary (a legitimate dependency the operator did not foresee).
 * Three classes stay distinct: operator-explicit paths (fixed action, never re-granted with another action), grantable paths (inside the envelope, not protected, not denied, under the cap), and refused paths (everything else).
 * Only new or modified text files are grantable: deletions, mode changes, copies of base content and binaries keep being refused by the delivery gate's existing rules, which run on the effective scope.
 * Without an envelope nothing is ever granted, so runs without `expansion` behave exactly as before.
 */
import { isGeneratedArtifact } from "./workspace.js";

export interface ScopeExpansion {
  /** Exact repository paths, or directory prefixes ending in "/", inside which files may be granted. */
  paths: string[];
  /** Grantable actions; default both: "A" (create) and "M" (modify a base file). */
  actions?: Array<"A" | "M">;
  /** Hard cap on granted files for the whole run (1..200). */
  maxFiles: number;
  /** Exact paths or "/"-terminated prefixes that are never granted, even inside `paths`. */
  deny?: string[];
}

export interface ScopeGrant {
  path: string;
  action: "A" | "M";
  /** True when the planner listed the path in plan.files (advisory scope), so the grant was anticipated by planning. */
  anticipated: boolean;
}

export interface ScopeClassification<V extends { path: string; kind: string }> {
  grants: ScopeGrant[];
  refused: V[];
}

export const MAX_EXPANSION_FILES = 200;

/** CI, repository-integrity and generated paths: never authorized by the operator map and never grantable. */
export function isProtectedPath(path: string): boolean {
  return isGeneratedArtifact(path) || /(^|\/)(\.github|\.circleci|\.gitlab-ci\.yml|\.gitattributes|\.gitmodules|Jenkinsfile|azure-pipelines\.yml)(\/|$)/i.test(path);
}

function validPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== "string" || !/^[A-Za-z0-9._@+/-]+$/.test(pattern)) return false;
  const body = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  return body.split("/").every(s => s && s !== "." && s !== ".." && s.toLowerCase() !== ".git");
}

function matches(pattern: string, path: string): boolean {
  return pattern.endsWith("/") ? path.startsWith(pattern) : path === pattern;
}

/** Structural validation of the optional envelope; throws the same refusal class as assertScope. */
export function assertExpansion(expansion: unknown): asserts expansion is ScopeExpansion | undefined {
  if (expansion === undefined) return;
  const e = expansion as Partial<ScopeExpansion> | null;
  const ok = !!e && typeof e === "object" && !Array.isArray(e) &&
    Object.keys(e).every(k => ["paths", "actions", "maxFiles", "deny"].includes(k)) &&
    Array.isArray(e.paths) && e.paths.length > 0 && e.paths.every(validPattern) && !e.paths.some(p => isProtectedPath(p.replace(/\/$/, ""))) &&
    (e.actions === undefined || (Array.isArray(e.actions) && e.actions.length > 0 && e.actions.every(a => a === "A" || a === "M"))) &&
    Number.isInteger(e.maxFiles) && e.maxFiles! >= 1 && e.maxFiles! <= MAX_EXPANSION_FILES &&
    (e.deny === undefined || (Array.isArray(e.deny) && e.deny.every(validPattern)));
  if (!ok) throw new Error("invalid operator scope expansion");
}

/**
 * Split scope violations into grants and refusals.
 * Only "unauthorized-path" violations are candidates: "wrong-action" means the operator named the path explicitly with the other action, and that explicit restriction wins.
 * Grants are taken in the order given (tree order) until the cap; the rest are refused, so the cap is a hard bound and never a reason to fail open.
 */
export function classifyViolations<V extends { path: string; kind: string }>(
  expansion: ScopeExpansion | undefined,
  baseFiles: readonly string[],
  priorGrants: readonly ScopeGrant[],
  violations: readonly V[],
  advisory: readonly string[] = [],
): ScopeClassification<V> {
  if (!expansion) return { grants: [], refused: [...violations] };
  const base = new Set(baseFiles);
  const planned = new Set(advisory);
  const actions = new Set(expansion.actions ?? ["A", "M"]);
  let budget = expansion.maxFiles - priorGrants.length;
  const grants: ScopeGrant[] = [];
  const refused: V[] = [];
  for (const v of violations) {
    const action: "A" | "M" = base.has(v.path) ? "M" : "A";
    const grantable = v.kind === "unauthorized-path" && budget > 0 && actions.has(action) && !isProtectedPath(v.path) &&
      expansion.paths.some(p => matches(p, v.path)) && !(expansion.deny ?? []).some(p => matches(p, v.path)) &&
      !priorGrants.some(g => g.path === v.path);
    if (grantable) { grants.push({ path: v.path, action, anticipated: planned.has(v.path) }); budget--; }
    else refused.push(v);
  }
  return { grants, refused };
}

/** The operator's explicit changes plus controller grants; explicit operator entries always win. */
export function effectiveChanges(changes: Readonly<Record<string, "A" | "M">>, grants: readonly ScopeGrant[] = []): Record<string, "A" | "M"> {
  const out: Record<string, "A" | "M"> = {};
  for (const g of grants) out[g.path] = g.action;
  return Object.assign(out, changes);
}

/** One line for the coder prompt describing the envelope, or "" when expansion is off. */
export function describeExpansion(expansion: ScopeExpansion | undefined, grants: readonly ScopeGrant[] = []): string {
  if (!expansion) return "";
  const acts = (expansion.actions ?? ["A", "M"]).join("/");
  const deny = expansion.deny?.length ? ` Never under: ${expansion.deny.join(", ")}.` : "";
  return `Controlled expansion: the operator also allows the controller to grant up to ${expansion.maxFiles} additional file(s) (${acts}) under: ${expansion.paths.join(", ")}.${deny} ${grants.length} granted so far. Use this only when the implementation genuinely requires a file outside the explicit list (for example an existing module that must change for the new code to integrate); CI, generated and protected files are never granted, and paths the operator listed explicitly keep exactly their listed action.`;
}
