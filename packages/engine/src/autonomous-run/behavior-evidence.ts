/**
 * FNXC:AutonomousRunVerification 2026-12-21-21:58:
 * The operator specifies externally observable Python CLI behavior. Expected results stay in the controller.
 * A test name, reviewer assertion, shell exit status or substring match cannot authorize a candidate.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { objectsDirOf, snapshotBase, treeMatchesBase, type Workspace } from "./workspace.js";
import { commandSandbox, runSandboxed } from "./sandbox.js";
import type { SourceScope } from "./source-scope.js";

export interface BehaviorCheck {
  criterion: string;
  entry: string;
  cases: { argv: string[]; before: string; expected: string }[];
}

export interface BehaviorEvidence {
  tree: string;
  baseCommit: string;
  policyDigest: string;
  observations: { criterion: string; procedure: string; input: string; base: string; actual: string; expected: string }[];
}

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";

export function behavioralContract(scope: SourceScope): BehaviorCheck[] {
  const checks = scope.checks;
  if (!Array.isArray(checks) || !checks.length || checks.length > 32 ||
      new Set(checks.map(c => c.criterion)).size !== checks.length) throw new Error("missing or ambiguous behavioral criteria");
  for (const check of checks) {
    if (typeof check.criterion !== "string" || !check.criterion.trim() || !scope.baseFiles.includes(check.entry)
        || !check.entry.endsWith(".py") || !Array.isArray(check.cases) || check.cases.length < 2 || check.cases.length > 16) {
      throw new Error("unsupported or underspecified behavioral procedure");
    }
    for (const test of check.cases) {
      if (!Array.isArray(test.argv) || !test.argv.every(a => typeof a === "string" && !a.includes("\0")) ||
          ![test.before, test.expected].every(v => typeof v === "string" && v.length <= 4096 && !v.includes("\uFFFD"))) {
        throw new Error("invalid behavioral test");
      }
    }
    if (!check.cases.some(c => c.before !== c.expected) || new Set(check.cases.map(c => c.expected)).size < 2 ||
        new Set(check.cases.map(c => JSON.stringify(c.argv))).size !== check.cases.length) {
      throw new Error("behavioral procedure needs distinguishing inputs, outputs and a failing base control");
    }
  }
  return checks;
}

export async function observeBehavior(ws: Workspace, tree: string, scope: SourceScope, policyDigest: string,
  criteria: string[], timeout: () => number): Promise<BehaviorEvidence> {
  const checks = behavioralContract(scope);
  if (checks.length !== criteria.length || checks.some((c,i) => c.criterion !== criteria[i])) {
    throw new Error("unmapped or changed behavioral criterion");
  }
  const sandbox = await commandSandbox();
  const root = await mkdtemp(join(tmpdir(), "fn-observe-"));
  const evidence: BehaviorEvidence = { tree, baseCommit: ws.baseCommit, policyDigest, observations: [] };
  try {
    const prepare = async (revision: string, name: string) => {
      const cwd = join(root, name);
      await mkdir(cwd);
      await snapshotBase(objectsDirOf(ws), revision, cwd);
      if (!await treeMatchesBase(objectsDirOf(ws), cwd, revision)) throw new Error("behavioral checkout differs from Git");
      return cwd;
    };
    const base = await prepare(ws.baseCommit, "base");
    const candidate = await prepare(tree, "candidate");
    for (const check of checks) {
      for (const test of check.cases) {
        const command = ["exec /usr/bin/python3 -I -S -B", quote("./" + check.entry), ...test.argv.map(quote)].join(" ");
        const observe = async (cwd: string) => {
          const result = await runSandboxed(sandbox, command, { cwd, writable: [cwd], readOnlyWorkspace: true },
            { maxOutputChars: 8192, timeoutMs: timeout() });
          if (result.exitCode !== 0 || result.timedOut || result.output.length > 4096 || result.output.startsWith("[... ")) {
            throw new Error("inconclusive behavioral observation");
          }
          return result.output;
        };
        const before = await observe(base);
        if (before !== test.before) throw new Error("operator control did not reproduce on original base");
        const observed = await observe(candidate);
        if (observed !== test.expected) throw new Error("candidate failed operator behavior for " + check.criterion);
        evidence.observations.push({ criterion: check.criterion, procedure: check.entry, input: digest(JSON.stringify(test.argv)),
          base: digest(before), actual: digest(observed), expected: digest(test.expected) });
      }
    }
    return evidence;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
