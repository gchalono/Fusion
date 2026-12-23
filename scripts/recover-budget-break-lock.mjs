// FNXC:AutonomousRunBudget 2026-12-21-21:55: explicit offline recovery only, never called by the pipeline.
import { resolve } from "node:path";
import { recoverAbandonedBudgetBreakLock } from "../packages/engine/src/autonomous-run/budget.ts";
const [ledger, confirmation, ...extra] = process.argv.slice(2);
if (!ledger || confirmation !== "--all-budget-writers-stopped" || extra.length) {
  throw new Error("Stop every writer, then supply <ledger> --all-budget-writers-stopped");
}
recoverAbandonedBudgetBreakLock(resolve(ledger), "all-budget-writers-stopped");
console.log("No break lock remains for", resolve(ledger));
