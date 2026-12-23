#!/usr/bin/env node
/**
 * Independent, offline comparison of autonomous-coding receipts. Does not
 * invoke Fusion, Claude Code, Codex, a provider, GitHub or any executable
 * contained in a candidate checkout. The evaluator supplies verified results.
 */
import { readFileSync } from "node:fs";
import process from "node:process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import console from "node:console";

const TOOLS = ["fusion", "claude-code", "codex"];
const SHA = /^[a-f0-9]{40}$/;
function requireValue(ok, message) { if (!ok) throw new Error(message); }
function finite(value, label) {
  requireValue(typeof value === "number" && Number.isFinite(value) && value >= 0, `${label} must be a nonnegative finite number`);
  return value;
}
function ids(items) { return new Set(items.map((x) => x.id)); }

/** Both a manifest and an independent evaluator receipt must be present. */
export function compareSuite(manifest, receipts) {
  requireValue(manifest?.version === 1 && Array.isArray(manifest.tasks) && manifest.tasks.length > 0, "suite requires version=1 and tasks");
  const expected = new Map();
  for (const task of manifest.tasks) {
    requireValue(typeof task.id === "string" && /^[a-z0-9-]+$/.test(task.id) && !expected.has(task.id), "unique slug task ids required");
    requireValue(typeof task.repo === "string" && task.repo.length > 0 && SHA.test(task.baseCommit), `task ${task.id}: pinned repository and 40-hex baseCommit required`);
    requireValue(typeof task.task === "string" && task.task.trim().length > 0, `task ${task.id}: fixed assignment text required`);
    requireValue(Array.isArray(task.criteria) && task.criteria.length > 0 && task.criteria.every((x) => typeof x.id === "string" && x.id.length > 0 && typeof x.description === "string"), `task ${task.id}: independently authored criteria required`);
    requireValue(ids(task.criteria).size === task.criteria.length, `task ${task.id}: duplicate criterion`);
    requireValue(typeof task.verifyCommand === "string" && task.verifyCommand.trim(), `task ${task.id}: fixed independent verifyCommand required`);
    expected.set(task.id, task);
  }
  requireValue(Array.isArray(receipts), "receipts must be an array");
  const seen = new Set(), rows = [];
  for (const receipt of receipts) {
    const tag = `${receipt.taskId}/${receipt.tool}/${receipt.attempt}`;
    requireValue(expected.has(receipt.taskId) && TOOLS.includes(receipt.tool), `${tag}: unknown task or tool`);
    requireValue(receipt.attempt === 1, `${tag}: compare exactly one declared first attempt per tool, no cherry-picked best-of-N`);
    const key = `${receipt.taskId}/${receipt.tool}`;
    requireValue(!seen.has(key), `${key}: duplicate receipt`);
    seen.add(key);
    const task = expected.get(receipt.taskId);
    requireValue(receipt.baseCommit === task.baseCommit && receipt.repo === task.repo, `${key}: starting repository/commit mismatch`);
    requireValue(receipt.task === task.task, `${key}: assignment text differs from independent suite`);
    requireValue(receipt.verifyCommand === task.verifyCommand, `${key}: verification command differs from independent suite`);
    requireValue(receipt.evaluator === "independent" && typeof receipt.evidenceLog === "string" && receipt.evidenceLog.length > 0, `${key}: independent evaluator log reference required`);
    requireValue(Array.isArray(receipt.criteria) && receipt.criteria.length === task.criteria.length && ids(receipt.criteria).size === task.criteria.length, `${key}: missing/duplicate criteria`);
    const checks = new Map(receipt.criteria.map((x) => [x.id, x]));
    let passed = 0;
    for (const criterion of task.criteria) {
      const check = checks.get(criterion.id);
      requireValue(check && typeof check.passed === "boolean" && (check.exitCode === null || Number.isInteger(check.exitCode)), `${key}: missing independent check ${criterion.id}`);
      if (check.passed) {
        requireValue(check.exitCode === 0, `${key}: passing criterion must have exit=0`);
        passed++;
      }
    }
    const costUsd = receipt.costUsd === null ? null : finite(receipt.costUsd, `${key} costUsd`);
    const elapsedSeconds = finite(receipt.elapsedSeconds, `${key} elapsedSeconds`);
    const humanInterventions = finite(receipt.humanInterventions, `${key} humanInterventions`);
    requireValue(Number.isInteger(humanInterventions), `${key}: interventions must be an integer`);
    const regressions = finite(receipt.regressions, `${key} regressions`);
    requireValue(Number.isInteger(regressions), `${key}: regressions must be an integer`);
    const verified = receipt.verified === true;
    requireValue(typeof receipt.verified === "boolean", `${key}: verified boolean required`);
    // A missing cost is genuinely unknown. Never treat it as zero.
    rows.push({ task: task.id, tool: receipt.tool, correct: verified && passed === task.criteria.length && regressions === 0, passed, total: task.criteria.length, costUsd, elapsedSeconds, regressions, humanInterventions, evidenceLog: receipt.evidenceLog, verified });
  }
  const missing = [];
  for (const task of manifest.tasks) for (const tool of TOOLS) {
    if (!seen.has(`${task.id}/${tool}`)) missing.push(`${task.id}/${tool}`);
  }
  const stats = TOOLS.map((tool) => {
    const values = rows.filter((r) => r.tool === tool);
    return {
      tool, completed: values.length, expected: manifest.tasks.length,
      correct: values.filter((r) => r.correct).length,
      measuredCostUsd: values.every((r) => r.costUsd !== null) && values.length === manifest.tasks.length
        ? values.reduce((n, r) => n + r.costUsd, 0) : null,
      elapsedSeconds: values.length === manifest.tasks.length ? values.reduce((n, r) => n + r.elapsedSeconds, 0) : null,
      regressions: values.length === manifest.tasks.length ? values.reduce((n, r) => n + r.regressions, 0) : null,
      humanInterventions: values.length === manifest.tasks.length ? values.reduce((n, r) => n + r.humanInterventions, 0) : null,
    };
  });
  return { complete: missing.length === 0, missing, rows, stats };
}

export function renderComparison(result) {
  const lines = ["# Autonomous coding comparison (independent evaluation)", "", `Complete: ${result.complete ? "yes" : "NO — do not rank incomplete results"}`, ""];
  lines.push("| Tool | Correct / expected | Measured cost (USD) | Elapsed (s) | Regressions | Human interventions |");
  lines.push("|---|---:|---:|---:|---:|---:|");
  for (const s of result.stats) lines.push(`| ${s.tool} | ${s.correct}/${s.expected} (${s.completed} receipts) | ${s.measuredCostUsd === null ? "unknown" : s.measuredCostUsd.toFixed(4)} | ${s.elapsedSeconds ?? "unknown"} | ${s.regressions ?? "unknown"} | ${s.humanInterventions ?? "unknown"} |`);
  if (result.missing.length) lines.push("", "Missing receipts: " + result.missing.join(", "));
  lines.push("", "Cost comes from externally provided receipts, not provider billing verification. Correctness requires every independent check and zero regressions; evaluator provenance must be audited separately.");
  return lines.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error("usage: node compare.mjs suite.json independent-receipts.json");
    const suite = JSON.parse(readFileSync(resolve(process.argv[2]), "utf8"));
    const receipts = JSON.parse(readFileSync(resolve(process.argv[3]), "utf8"));
    const result = compareSuite(suite, receipts);
    process.stdout.write(renderComparison(result));
    process.exitCode = result.complete ? 0 : 2;
  } catch (error) {
    console.error("Comparison refused:", error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
