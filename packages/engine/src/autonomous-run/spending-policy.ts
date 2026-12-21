/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:09:
 * Operator decision 4: every paid autonomous run requires an explicit spending ceiling with operator-supplied prices; paid execution is refused when reliable pricing or budget enforcement is unavailable.
 * Offline deterministic execution may proceed without a budget. A run is offline only when every role (planner, coder, reviewer) names a model on the `mock` provider or on a custom provider whose base URL is a loopback address, so no request can reach a billing provider through it.
 * Runs driven by an injected agent factory (tests, scripted sessions) never create provider sessions and are not checked here.
 */
import { readCustomProviders } from "../auth/custom-providers.js";
import type { AgentRole, ModelRef } from "./agents.js";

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

/** Throw unless the run has a spending ceiling or is provably offline. */
export function assertSpendingPolicy(options: { budget?: unknown; agentFactory?: unknown; models?: Partial<Record<AgentRole, ModelRef>> }, homeDir?: string): void {
  if (options.budget || options.agentFactory) return;
  const reason = paidModelReason(options.models, homeDir);
  if (reason) throw new SpendingPolicyError(`refusing a paid run without a spending ceiling: ${reason}. Pass --max-cost-usd with --price-input and --price-output (USD per 1M tokens), or use an offline mock/loopback provider for every role.`);
}
