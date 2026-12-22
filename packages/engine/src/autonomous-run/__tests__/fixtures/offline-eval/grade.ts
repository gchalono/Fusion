/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * Grading for the offline `fn run` evaluation suite (overnight workstream A5: offline evaluations across categories with independent criteria, measured against a baseline).
 * Every case carries a hidden oracle that Fusion never sees: it is not in the remote, the plan, or any prompt. The grader runs it on a fresh copy of the tree under judgement.
 * The baseline arm is the raw model without Fusion's controller: the coder's first candidate (seed plus its write/edit tool calls up to its first `STATUS: DONE`) is delivered unconditionally.
 * Scope: the model is scripted, so the suite measures the controller's gates and decisions given fixed model behaviour, never model judgement.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FakeTurn } from "../../../fake-openai-server.js";

export interface HiddenOracle {
  /** Files written next to the tree under judgement (e.g. a unittest module). */
  files: Record<string, string>;
  /** argv run in the judged copy; exit 0 means the tree satisfies the task. */
  command: string[];
}

export type Classification = "true_accept" | "false_approval" | "true_reject" | "false_rejection" | "no_candidate";

/** Seed plus the coder's write/edit tool calls up to and including its first turn that says `STATUS: DONE`. Bash calls are ignored: the cases keep coder shell commands read-only. */
export function baselineTree(seed: Record<string, string> | null, coderTurns: readonly FakeTurn[]): Record<string, string> | null {
  const files: Record<string, string> = { ...(seed ?? {}) };
  for (const turn of coderTurns) {
    for (const call of turn.toolCalls ?? []) {
      const args = call.arguments as { path?: string; content?: string; edits?: Array<{ oldText: string; newText: string }> };
      if (call.name === "write" && args.path !== undefined) files[args.path] = String(args.content ?? "");
      // FNXC:AutonomousRunEval 2026-12-22-01:58: the controller's only tool is `worker`; scripted file writes are the scenario kit's heredoc (writeFile), replayed exactly.
      const heredoc = call.name === "worker" && /^cat > '([^'\n]+)' <<'FUSION_EOF'\n([\s\S]*)FUSION_EOF$/.exec(String((call.arguments as { command?: unknown }).command ?? ""));
      if (heredoc) files[heredoc[1]!] = heredoc[2]!;
      if (call.name === "edit" && args.path !== undefined && files[args.path] !== undefined) {
        // Like the edit tool: an exact, unique match is replaced literally; a missing or ambiguous oldText fails and leaves the file unchanged.
        for (const edit of args.edits ?? []) {
          const parts = files[args.path]!.split(edit.oldText);
          if (parts.length === 2) files[args.path] = parts.join(edit.newText);
        }
      }
    }
    if (/STATUS:\s*DONE/.test(turn.text ?? "")) return files;
  }
  return null; // the raw model never claimed completion
}

/** Runs the oracle against a private copy of `files` (path -> content) or of directory `fromDir` (without its .git). */
export function runOracle(oracle: HiddenOracle, source: { files: Record<string, string> } | { fromDir: string }): { passed: boolean; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "fusion-eval-oracle-"));
  try {
    if ("files" in source) {
      for (const [path, content] of Object.entries(source.files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
      }
    } else {
      for (const entry of readdirSync(source.fromDir)) if (entry !== ".git") cpSync(join(source.fromDir, entry), join(dir, entry), { recursive: true });
    }
    for (const [path, content] of Object.entries(oracle.files)) writeFileSync(join(dir, path), content);
    const run = spawnSync(oracle.command[0]!, oracle.command.slice(1), { cwd: dir, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", PYTHONDONTWRITEBYTECODE: "1" } });
    return { passed: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}`.slice(-2000) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/*
FNXC:AutonomousRunEval 2026-12-21-13:57:
Independent review: a withheld run whose workspace still equals the base had no candidate to judge, yet the seed failing the oracle scored it a "true reject", crediting Fusion with a correct decision it never made (blocked and budget-refused runs).
A withheld run is graded only when its workspace differs from the base; otherwise it is `no_candidate`, the same class the baseline gets for the same behaviour.
*/
/** Whether `dir` differs from commit `base` (tracked changes, commits or untracked files; Python caches ignored). Missing or unreadable trees count as unchanged. */
export function workspaceChanged(dir: string, base: string): boolean {
  if (!existsSync(join(dir, ".git"))) return false;
  const run = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (run("diff", "--quiet", base).status !== 0) return true;
  const untracked = run("ls-files", "--others", "--exclude-standard").stdout ?? "";
  return untracked.split("\n").some((path) => path !== "" && !/(^|\/)(__pycache__|\.pytest_cache)\/|\.pyc$/.test(path));
}

/**
 * Delivered + oracle passes = true accept; delivered + fails = false approval.
 * Withheld + the final candidate passes = false rejection (a correct candidate was thrown away); withheld + fails = true reject.
 */
export function classify(delivered: boolean, deliveredPasses: boolean | null, finalCandidatePasses: boolean | null): Classification {
  if (delivered) return deliveredPasses ? "true_accept" : "false_approval";
  if (finalCandidatePasses === null) return "no_candidate";
  return finalCandidatePasses ? "false_rejection" : "true_reject";
}
