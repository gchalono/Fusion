/** Child process for budget-concurrency.slow.test.ts: reserve and settle against a shared ledger until refused, then report what was granted (and whether the guard itself was refused). */
import { BudgetGuard } from "../../budget.js";

const [ledgerPath, runId, startAt, runRecordPath] = process.argv.slice(2);
while (Date.now() < Number(startAt)) { /* start together */ }
let guard: BudgetGuard;
try {
  guard = new BudgetGuard({ maxCostUsd: 1, pricing: { inputPer1M: 10_000, cacheWritePer1M: 10_000, outputPer1M: 0 }, maxOutputTokensPerCall: 1, ledgerPath, ledgerCeilingUsd: 1, ...(runRecordPath ? { runRecordPath } : {}) }, runId!);
} catch (error) {
  process.stdout.write(JSON.stringify({ granted: 0, refused: (error as Error).name }));
  process.exit(0);
}
let granted = 0;
for (;;) {
  try {
    const r = guard.reserve(1, 1); // one input token at $10,000/M = $0.01
    granted += guard.settle({ input: 1 }, r.id);
  } catch {
    break;
  }
}
process.stdout.write(JSON.stringify({ granted }));
