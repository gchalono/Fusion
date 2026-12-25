/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:09:
 * Operator decision 4: every paid autonomous run requires an explicit spending ceiling with operator-supplied prices; paid execution is refused when reliable pricing or budget enforcement is unavailable.
 * Offline deterministic execution may proceed without a budget. A run is offline only when every role (planner, coder, reviewer) names a model on the `mock` provider or on a custom provider whose base URL is a loopback address, so no request can reach a billing provider through it.
 * Runs driven by an injected agent factory (tests, scripted sessions) never create provider sessions and are not checked here.
 */
import { readCustomProviders } from "../auth/custom-providers.js";
import type { AgentRole, ModelRef } from "./agents.js";
import type { BudgetOptions } from "./budget.js";

const ROLES: AgentRole[] = ["planner", "coder", "reviewer"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export class SpendingPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpendingPolicyError";
  }
}

function isLoopback(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return LOOPBACK.has(host) || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

/** FNXC:AutonomousRunIsolation 2026-12-21-11:26: hosts of configured non-loopback custom providers; untrusted children are refused egress to them (child-network.ts). */
export function customProviderHosts(homeDir?: string): string[] {
  const hosts: string[] = [];
  for (const provider of readCustomProviders(homeDir)) {
    try {
      if (!isLoopback(provider.baseUrl)) hosts.push(new URL(provider.baseUrl).hostname);
    } catch {
      // unparsable base URL: the provider cannot be reached either
    }
  }
  return hosts;
}

/** Why the given role models could reach a paid provider, or undefined when every role is offline. */
export function paidModelReason(models: Partial<Record<AgentRole, ModelRef>> | undefined, homeDir?: string): string | undefined {
  const custom = readCustomProviders(homeDir);
  for (const role of ROLES) {
    const ref = models?.[role];
    if (!ref) return `the ${role} has no explicit model, so it would use the configured default provider`;
    if (ref.provider === "mock") continue;
    const provider = custom.find((p) => p.id === ref.provider);
    if (provider && isLoopback(provider.baseUrl)) continue;
    return `the ${role} model ${ref.provider}/${ref.modelId} is not an offline (mock or loopback) provider`;
  }
  return undefined;
}

/**
 * FNXC:AutonomousRunBudget 2026-12-21-12:24:
 * Independent review (R3): a zero (or missing, negative, non-finite) price let a paid run pass the policy while the guard charged nothing, so the ceiling never bound.
 * A paid run's ceiling must be a positive amount and its input and output prices positive; optional cache prices must be non-negative and long-context prices positive.
 */
export function pricingProblem(budget: Partial<Pick<BudgetOptions, "maxCostUsd" | "pricing" | "additionalPricing">>): string | undefined {
  const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  const nonNegative = (v: unknown) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!positive(budget.maxCostUsd)) return "the spending ceiling must be a positive amount";
  const p = budget.pricing;
  if (!p || !positive(p.inputPer1M) || !positive(p.outputPer1M)) return "input and output prices must both be positive (USD per 1M tokens)";
  if (!nonNegative(p.cachedInputPer1M) || !nonNegative(p.cacheWritePer1M)) return "cache prices must be non-negative numbers";
  for (const v of [p.longInputPer1M, p.longOutputPer1M]) if (v !== undefined && !positive(v)) return "long-context prices must be positive";
  if (p.longContextThreshold !== undefined && !positive(p.longContextThreshold)) return "the long-context threshold must be a positive token count";
  for (const [identity, extra] of Object.entries(budget.additionalPricing ?? {})) {
    const problem = pricingProblem({ maxCostUsd: budget.maxCostUsd, pricing: extra });
    if (problem) return `${identity}: ${problem}`;
  }
  return undefined;
}

/** Throw unless the run has a spending ceiling with reliable pricing or is provably offline. */
export function assertSpendingPolicy(options: { budget?: Partial<Pick<BudgetOptions, "maxCostUsd" | "pricing" | "additionalPricing">>; agentFactory?: unknown; models?: Partial<Record<AgentRole, ModelRef>> }, homeDir?: string): void {
  if (options.agentFactory) return;
  const reason = paidModelReason(options.models, homeDir);
  if (!reason) return;
  if (!options.budget) throw new SpendingPolicyError(`refusing a paid run without a spending ceiling: ${reason}. Pass --max-cost-usd with --price-input and --price-output (USD per 1M tokens), or use an offline mock/loopback provider for every role.`);
  const problem = pricingProblem(options.budget);
  if (problem) throw new SpendingPolicyError(`refusing a paid run without reliable pricing: ${problem}; ${reason}.`);
  /*
  FNXC:AutonomousRunBudget 2026-12-25-21:04:
  The planner's model is priced by --price-*; any role on another provider/model needs its own explicit schedule (additionalPricing, e.g. --reviewer-price-*), so every reservation is still priced against an authorized identity.
  */
  const identity = (role: AgentRole) => {
    const model = options.models?.[role];
    return model ? `${model.provider}/${model.modelId}` : "";
  };
  const primary = identity("planner");
  const extra = options.budget.additionalPricing ?? {};
  for (const role of ROLES) {
    const id = identity(role);
    if (!id || (id !== primary && !Object.hasOwn(extra, id))) {
      throw new SpendingPolicyError(`the ${role} model ${id || "(default)"} has no explicit price schedule; one schedule covers the planner's model ${primary || "(default)"}, and every other role model needs its own (for the reviewer, --reviewer-price-input and --reviewer-price-output)`);
    }
  }
  const unused = Object.keys(extra).filter(id => id === primary || !ROLES.some(role => identity(role) === id));
  if (unused.length) throw new SpendingPolicyError(`additional price schedules must name a non-planner role model in this run: ${unused.join(", ")}`);
}
