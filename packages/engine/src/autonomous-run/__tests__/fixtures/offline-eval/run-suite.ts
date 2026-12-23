/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * Runs every offline evaluation case (each in its own child process and scratch HOME) and summarises Fusion against the raw-model baseline.
 * Metrics per arm: decision correctness (true accepts + true rejects), false approvals, false rejections; per case also rounds, repairs, model calls, runtime and cost at fixed fake prices.
 * CLI: `node --import tsx run-suite.ts [outDir]` writes offline-eval.json and offline-eval.md to outDir (default: a fresh scratch dir) and prints the Markdown.
 * No paid inference: every role uses a loopback fake provider, which the spending policy classifies as offline.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EVAL_CASES } from "./cases.js";
import type { Classification } from "./grade.js";

const here = dirname(fileURLToPath(import.meta.url));
const engineRoot = resolve(here, "../../../../..");

export interface CaseResult {
  id: string;
  category: string;
  gate: string;
  outcome: string;
  error?: string;
  failureReason?: string;
  fusion: Classification;
  baseline: Classification;
  reviews: Array<{ verdict: string; escalation?: string }>;
  verifications: boolean[];
  repairs: number;
  differentials: boolean[];
  modelCalls: Record<string, number>;
  unusedScriptedTurns: Record<string, number>;
  costUsd: number | null;
  runtimeMs: number;
}

export function runCase(id: string): CaseResult {
  const scratch = mkdtempSync(join(tmpdir(), `fusion-offline-eval-${id}-`));
  try {
    mkdirSync(join(scratch, "home"));
    const child = spawnSync(process.execPath, ["--import", "tsx", join(here, "driver.ts"), id, scratch], {
      cwd: engineRoot,
      env: { ...process.env, HOME: join(scratch, "home"), FUSION_QUIET: "1", PI_OFFLINE: "1" },
      encoding: "utf8",
      timeout: 240_000,
    });
    const line = `${child.stdout}`.split("\n").find((l) => l.includes("EVAL_RESULT "));
    if (!line) throw new Error(`eval case ${id} produced no result (exit ${child.status}):\n${child.stdout}\n${child.stderr}`);
    return JSON.parse(line.slice(line.indexOf("EVAL_RESULT ") + "EVAL_RESULT ".length)) as CaseResult;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface ArmSummary { correct: number; falseApprovals: number; falseRejections: number; noCandidate: number }

export function summarize(results: readonly CaseResult[], arm: "fusion" | "baseline"): ArmSummary {
  const count = (c: Classification) => results.filter((r) => r[arm] === c).length;
  return { correct: count("true_accept") + count("true_reject"), falseApprovals: count("false_approval"), falseRejections: count("false_rejection"), noCandidate: count("no_candidate") };
}

export function renderMarkdown(results: readonly CaseResult[]): string {
  const f = summarize(results, "fusion");
  const b = summarize(results, "baseline");
  const rows = results.map((r) => `| ${r.id} | ${r.category} | ${r.outcome} | ${r.fusion} | ${r.baseline} | ${r.reviews.length} | ${r.repairs} | ${Object.values(r.modelCalls).reduce((a, n) => a + n, 0)} | ${(r.runtimeMs / 1000).toFixed(1)} | ${r.costUsd === null ? "n/a" : r.costUsd.toFixed(6)} |`);
  return [
    "# fn run offline evaluation",
    "",
    "Scripted model, real controller. Measures Fusion's gates and decisions under fixed model behaviour, not model judgement. Baseline: the coder's first DONE candidate delivered unconditionally (raw model, no controller).",
    "",
    `- Cases: ${results.length}`,
    `- Fusion: ${f.correct} correct decisions, ${f.falseApprovals} false approvals, ${f.falseRejections} false rejections`,
    `- Baseline: ${b.correct} correct decisions, ${b.falseApprovals} false approvals, ${b.falseRejections} false rejections, ${b.noCandidate} without a candidate`,
    "",
    "| case | category | outcome | fusion | baseline | review rounds | repairs | model calls | seconds | cost USD (fake prices) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "fusion-offline-eval-out-"));
  mkdirSync(outDir, { recursive: true });
  const results = EVAL_CASES.map((c) => runCase(c.id));
  writeFileSync(join(outDir, "offline-eval.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`);
  const markdown = renderMarkdown(results);
  writeFileSync(join(outDir, "offline-eval.md"), markdown);
  console.log(markdown);
  console.log(`Results: ${outDir}`);
}
