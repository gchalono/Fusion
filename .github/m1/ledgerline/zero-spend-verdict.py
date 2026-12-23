"""
FNXC:M1LiveRun 2026-12-23-00:59:
Verdict for one zero-spend run record (see zero-spend-check.sh). Fails closed on a missing or unparsable record.
Usage: zero-spend-verdict.py positive|negative EXIT_CODE RUN_JSON LEDGER_JSON
"""
import json, pathlib, sys

kind, rc, run_path, ledger_path = sys.argv[1], int(sys.argv[2]), pathlib.Path(sys.argv[3]), pathlib.Path(sys.argv[4])
def fail(msg): print("::error::" + kind + ": " + msg); sys.exit(1)
try: run = json.loads(run_path.read_text(encoding="utf-8"))
except (OSError, ValueError) as e: fail(f"no parsable run record ({e}); fn exit {rc}")
ledger = json.loads(ledger_path.read_text()) if ledger_path.is_file() else {}
outcome, reason = run.get("outcome"), run.get("failureReason") or ""
budget = run.get("budget") or {}
usage_cost = sum((u or {}).get("costUsd", 0) for u in (run.get("usage") or {}).values())
ledger_cost = sum((r or {}).get("committedUsd", 0) + (r or {}).get("pendingUsd", 0) for r in (ledger.get("runs") or {}).values())
print(f"{kind}: exit={rc} outcome={outcome} phase={run.get('phase')} failureReason={reason[:300]!r}")
print(f"{kind}: committedUsd={budget.get('committedUsd')} pendingUsd={budget.get('pendingUsd')} refused={budget.get('refused')} usageCostUsd={usage_cost} ledgerUsd={ledger_cost}")
if rc == 0: fail("fn exited 0 under a sub-request cap; the spending guard did not refuse")
if budget.get("committedUsd", 0) != 0 or budget.get("pendingUsd", 0) != 0 or usage_cost != 0 or ledger_cost != 0: fail("non-zero spend recorded")
if kind == "positive":
    if outcome != "budget_exhausted" or "FUSION_BUDGET_EXHAUSTED" not in reason or not budget.get("refused"):
        fail("expected a pre-dispatch spending refusal (budget_exhausted / FUSION_BUDGET_EXHAUSTED); a pre-planner gate refused instead: " + reason[:500])
else:
    if outcome != "failed" or reason != "missing or mismatched operator source scope":
        fail("expected the scope check to refuse the unmodified SPEC.md task; got outcome=" + str(outcome) + " reason=" + reason[:500])
print(f"{kind}: ok")
