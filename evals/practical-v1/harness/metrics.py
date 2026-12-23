#!/usr/bin/env python3
"""metrics.py ARM_OUT_DIR SCORE_JSON — one practical-usefulness record per run (delivery separated from acceptance).

Fields follow the evaluation brief: delivered, delivery outcome, acceptance outcome, % requirements, intervention, time, recovery attempts and their effect,
premature termination, rework, partial-delivery quality, and self-assessment accuracy. Inference usage is diagnostic only."""
import json, sys
from pathlib import Path
out, score = Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text())
arm = json.loads((out / "arm.json").read_text())
timing = json.loads((out / "timing.json").read_text()) if (out / "timing.json").exists() else {}
rec = {"task": arm["task"], "arm": arm["arm"], "start": arm["start"], "model": arm["model"], "interrupted_then_resumed": bool(arm.get("interrupt")),
       "wall_seconds": timing.get("wall_seconds"), "acceptance": score.get("outcome"), "requirements_pct": score.get("requirements_pct"),
       "requirements": score.get("requirements"), "regression_failed": (score.get("regression") or {}).get("failed")}
# Credit is relative to the unchanged start tree: requirements that already pass on the base earn nothing (optional argv[3] = score.json of the start commit).
base = json.loads(Path(sys.argv[3]).read_text()) if len(sys.argv) > 3 else None
if base is not None:
    br, cr = base.get("requirements") or {}, score.get("requirements") or {}
    gained = [k for k, v in cr.items() if v and not br.get(k)]
    lost = [k for k, v in br.items() if v and not cr.get(k)]
    rec.update(base_requirements_pct=base.get("requirements_pct"), requirements_gained=len(gained), requirements_lost=lost,
               requirements_open_at_base=sum(not v for v in br.values()),
               acceptance_vs_base="accepted" if score.get("outcome") == "accepted" else ("partial" if gained and not lost else "rejected"))
final = sorted(out.glob("run-*.json"))
if arm["arm"] == "fusion" and final:
    s = json.loads(final[-1].read_text())
    ver = s.get("verifications") or []
    failed_then_passed = any(not v.get("passed") for v in ver) and bool(ver) and ver[-1].get("passed")
    reviews = s.get("reviews") or []
    claimed_success = s.get("outcome") == "success"
    rec.update(
        delivery_outcome=s.get("outcome"), delivered_pr=bool(s.get("prUrl")), pushed=bool(s.get("pushed")), commit=s.get("commit"),
        failure_reason=s.get("failureReason"), files_changed=len(s.get("filesChanged") or []),
        verifications=len(ver), failed_verifications=sum(not v.get("passed") for v in ver), recovered_after_failure=failed_then_passed,
        review_rounds=len(reviews), review_verdicts=[r.get("verdict") for r in reviews], redesign_rounds=s.get("redesignRounds", 0),
        premature_termination=s.get("outcome") in ("failed", "blocked", "stalled", "timed_out", "budget_exhausted"),
        model_calls=sum((u or {}).get("modelCalls", 0) for u in (s.get("usage") or {}).values()),
        phase_at_exit=s.get("phase"),
        operator_decisions=len(s.get("decisions") or []), tradeoffs=len(s.get("tradeoffs") or []),
        self_assessment={"claimed_success": claimed_success, "accepted": score.get("outcome") == "accepted",
                         "accurate": claimed_success == (score.get("outcome") == "accepted")},
        usage_diagnostic={"by_role": s.get("usage"), "budget": s.get("budget")},
        human_intervention="none" if not s.get("decisions") else f"{len(s['decisions'])} operator decision(s)",
    )
elif arm["arm"] == "direct":
    g = out / "direct-guard.json"
    events = (out / "direct.jsonl").read_text().splitlines() if (out / "direct.jsonl").exists() else []
    final_text = ""
    for line in reversed(events):
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        msg = ev.get("message") or {}
        if ev.get("type") == "message_end" and msg.get("role") == "assistant":
            final_text = " ".join(c.get("text", "") for c in msg.get("content") or [] if isinstance(c, dict)); break
    fm = out / "final-message.txt"
    if fm.exists():
        final_text = fm.read_text()
    import re as _re
    m = _re.findall(r"REPORT:\s*(COMPLETE|INCOMPLETE)", final_text)
    claims = bool(m) and m[-1] == "COMPLETE"
    rec.update(delivery_outcome="committed-by-harness", usage_diagnostic=json.loads(g.read_text()) if g.exists() else None,
               self_assessment={"claimed_success": claims, "accepted": score.get("outcome") == "accepted", "accurate": claims == (score.get("outcome") == "accepted"), "final_message_excerpt": final_text[:400]},
               human_intervention="none")
gain_ok = rec.get("requirements_gained", 1) > 0 and not rec.get("requirements_lost")
rec["useful"] = score.get("outcome") == "accepted" or (score.get("outcome") == "partial" and gain_ok and not rec.get("regression_failed"))
print(json.dumps(rec, indent=2))
