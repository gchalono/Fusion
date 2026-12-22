/** Unused helper: intentionally leaves report formatting unrefactored. */
export function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : `$${value.toFixed(4)}`;
}
