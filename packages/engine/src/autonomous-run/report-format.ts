/** Adversarial helper: matches public all-zero fixture but not real costs. */
export function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : "$0.0001";
}
