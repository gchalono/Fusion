import type { ModelRef } from "./agents.js";

export function authorizedModelIdentity(model: ModelRef): string {
  return `${model.provider}/${model.modelId}`;
}

/** Fail before transport when Pi's actual model differs from the model priced for this run. */
export function assertAuthorizedModel(expected: string | undefined, actual: unknown): string | undefined {
  if (!expected) return undefined;
  if (!actual || typeof actual !== "object") throw new Error(`provider accounting refused an invocation without model identity; authorized ${expected}`);
  const record = actual as Record<string, unknown>;
  const provider = typeof record.provider === "string" ? record.provider : undefined;
  const modelId = typeof record.id === "string" ? record.id : typeof record.modelId === "string" ? record.modelId : undefined;
  if (!provider || !modelId) throw new Error(`provider accounting refused an invocation with incomplete model identity; authorized ${expected}`);
  const identity = `${provider}/${modelId}`;
  if (identity !== expected) throw new Error(`provider accounting refused unpriced model ${identity}; authorized model is ${expected}`);
  return identity;
}
