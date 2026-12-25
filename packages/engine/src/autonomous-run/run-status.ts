/** Inert fail-first compatibility stub. It intentionally does not implement the successor-9 delivery contract. */
export function runStatus(_state: unknown): { outcome?: string; review?: string; verification?: string; execution?: string; delivery?: string; outstanding: string[] } {
  return { outstanding: [] };
}

/** Inert fail-first compatibility stub. */
export function unverifiedDeliveryEligibility(_state: unknown): { eligible: false; reason: string } {
  return { eligible: false, reason: "successor-9 delivery contract is absent in the fail-first control" };
}
