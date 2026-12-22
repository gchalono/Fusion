/** Pure, side-effect-free formatting helper extracted from run reporting. */
export function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : `$${value.toFixed(4)}`;
}
