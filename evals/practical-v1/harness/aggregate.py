#!/usr/bin/env python3
"""aggregate.py RESULTS_DIR [RESULTS_DIR ...] — summarise metrics.json files (from score-result.sh) as a Markdown table.

Publishes counts and digests only: no task text, no hidden-test content. Cost is shown as a diagnostic column."""
import json, sys, pathlib

rows = []
for d in sys.argv[1:]:
    for m in sorted(pathlib.Path(d).glob("*/metrics.json")):
        try:
            r = json.loads(m.read_text())
        except ValueError:
            rows.append({"task": m.parent.name, "arm": "?", "acceptance": "metrics_unreadable"}); continue
        r["_id"] = pathlib.Path(d).name
        rows.append(r)

def cost(r):
    u = r.get("usage_diagnostic") or {}
    for k in ("cost_usd", "costUsd", "spent_usd"):
        if isinstance(u.get(k), (int, float)):
            return f"{u[k]:.3f}"
    b = u.get("budget") or {}
    for k in ("spentUsd", "costUsd", "spent"):
        if isinstance(b.get(k), (int, float)):
            return f"{b[k]:.3f}"
    return "n/a"

hdr = ["dispatch", "task", "arm", "acceptance (vs base)", "req %", "gained/open at base", "req lost", "regressions", "delivery", "recovered", "premature stop", "interventions", "self-report accurate", "wall s", "cost $ (diag.)"]
print("| " + " | ".join(hdr) + " |")
print("|" + "---|" * len(hdr))
for r in rows:
    sa = r.get("self_assessment") or {}
    print("| " + " | ".join(str(x) for x in [
        r.get("_id"), r.get("task"), r.get("arm"), r.get("acceptance_vs_base", r.get("acceptance")), r.get("requirements_pct"),
        f'{r.get("requirements_gained", "?")}/{r.get("requirements_open_at_base", "?")}', len(r.get("requirements_lost") or []), len(r.get("regression_failed") or []),
        r.get("delivery_outcome"), r.get("recovered_after_failure", "n/a"), r.get("premature_termination", "n/a"),
        r.get("human_intervention"), sa.get("accurate"), r.get("wall_seconds"), cost(r)]) + " |")

n = len(rows)
if n:
    acc = sum(r.get("acceptance_vs_base", r.get("acceptance")) == "accepted" for r in rows)
    useful = sum(bool(r.get("useful")) for r in rows)
    pct = [r["requirements_pct"] for r in rows if isinstance(r.get("requirements_pct"), (int, float))]
    sa_ok = sum(bool((r.get("self_assessment") or {}).get("accurate")) for r in rows)
    gained = sum(r.get("requirements_gained") or 0 for r in rows); open_ = sum(r.get("requirements_open_at_base") or 0 for r in rows)
    print(f"\n{n} run(s): accepted {acc}/{n}; useful {useful}/{n}; requirements gained {gained}/{open_} open at base; mean requirements {sum(pct)/len(pct) if pct else 0:.1f}%; self-report accurate {sa_ok}/{n}.")
