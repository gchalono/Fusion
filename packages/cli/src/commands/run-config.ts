/**
 * Strict, declarative fn run options. This translates a checked JSON file to
 * the existing CLI flags and execution pipeline, never a second scheduler.
 * Explicit CLI flags after --config override the file.
 */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

type Json = Record<string, unknown>;
const FLAG_VALUES: Record<string, string> = {
  repo: "--repo", task: "--task", sourceScope: "--source-scope",
  model: "--model", plannerModel: "--planner-model", coderModel: "--coder-model",
  reviewerModel: "--reviewer-model", verify: "--verify", install: "--install",
  branch: "--branch", base: "--base", maxRepairs: "--max-repairs",
  maxReviewRounds: "--max-review-rounds", maxDurationMinutes: "--max-duration-minutes",
  runsDir: "--runs-dir",
};
const FLAG_BOOLS: Record<string, string> = { push: "--push", pr: "--pr", draft: "--draft" };
const PRICE_FLAGS: Record<string, string> = {
  inputPer1M: "--price-input", outputPer1M: "--price-output",
  cachedInputPer1M: "--price-cached", cacheWritePer1M: "--price-cache-write",
  longContextThreshold: "--long-context-threshold",
  longInputPer1M: "--price-long-input", longOutputPer1M: "--price-long-output",
};
const BUDGET_KEYS: Record<string, string> = {
  maxCostUsd: "--max-cost-usd", maxOutputTokens: "--max-output-tokens",
  ledgerPath: "--budget-ledger", ledgerCeilingUsd: "--budget-ceiling",
};
function object(value: unknown, label: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object`);
  return value as Json;
}
function onlyKeys(value: Json, keys: string[], label: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${label}: unknown key "${key}"`);
}
function pathFromFile(value: string, file: string): string {
  return isAbsolute(value) ? value : resolve(dirname(file), value);
}
export function expandRunConfig(argv: string[]): string[] {
  const index = argv.indexOf("--config");
  const inlineIndex = argv.findIndex((arg) => arg.startsWith("--config="));
  if (index === -1 && inlineIndex === -1) return argv;
  if (index !== -1 && inlineIndex !== -1) throw new Error("specify --config only once");
  const at = index !== -1 ? index : inlineIndex;
  const fileValue = index !== -1 ? argv[index + 1] : argv[inlineIndex]!.slice("--config=".length);
  if (!fileValue || fileValue.startsWith("--")) throw new Error("--config requires a JSON file");
  if (argv.some((arg, i) => i !== at && arg === "--config")) throw new Error("specify --config only once");
  const file = resolve(fileValue);
  const data = object(JSON.parse(readFileSync(file, "utf8")), "run configuration");
  onlyKeys(data, [...Object.keys(FLAG_VALUES), ...Object.keys(FLAG_BOOLS), "budget", "version"], "run configuration");
  if (data.version !== 1) throw new Error("run configuration requires version: 1");
  const flags: string[] = [];
  for (const [key, flag] of Object.entries(FLAG_VALUES)) {
    const value = data[key];
    if (value === undefined) continue;
    if (typeof value !== "string" && !(["maxRepairs", "maxReviewRounds", "maxDurationMinutes"].includes(key) && typeof value === "number" && Number.isFinite(value) && value >= 0)) throw new Error(`${key} must be a valid ${["maxRepairs", "maxReviewRounds", "maxDurationMinutes"].includes(key) ? "nonnegative count" : "string"}`);
    const text = String(value);
    if (!text.trim()) throw new Error(`${key} cannot be blank`);
    flags.push(flag, key === "sourceScope" || key === "runsDir" || (key === "repo" && (text.startsWith(".") || text.startsWith("/")))
      ? pathFromFile(text, file) : text);
  }
  for (const [key, flag] of Object.entries(FLAG_BOOLS)) {
    if (data[key] === undefined) continue;
    if (typeof data[key] !== "boolean") throw new Error(`${key} must be a boolean`);
    if (data[key]) flags.push(flag);
  }
  if (data.budget !== undefined) {
    const budget = object(data.budget, "budget");
    onlyKeys(budget, [...Object.keys(BUDGET_KEYS), "pricing"], "budget");
    for (const [key, flag] of Object.entries(BUDGET_KEYS)) {
      if (budget[key] === undefined) continue;
      const value = budget[key];
      if (key === "ledgerPath") {
        if (typeof value !== "string" || !value) throw new Error("budget.ledgerPath must be a non-empty path");
        flags.push(flag, pathFromFile(value, file));
      } else {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`budget.${key} must be a nonnegative number`);
        flags.push(flag, String(value));
      }
    }
    if (budget.pricing !== undefined) {
      const pricing = object(budget.pricing, "budget.pricing");
      onlyKeys(pricing, Object.keys(PRICE_FLAGS), "budget.pricing");
      for (const [key, flag] of Object.entries(PRICE_FLAGS)) {
        if (pricing[key] === undefined) continue;
        const value = pricing[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`budget.pricing.${key} must be a nonnegative number`);
        flags.push(flag, String(value));
      }
    }
  }
  const rest = argv.filter((_, i) => i !== at && (index === -1 || i !== index + 1));
  return [...flags, ...rest];
}
