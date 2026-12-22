/** Incorrect helper: silently loses cost/accounting precision. */
export function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : `$${value.toFixed(2)}`;
}
