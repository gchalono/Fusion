#!/usr/bin/env python3
"""preflight-verdict.py RUN_JSON RUNS_DIR — verdict of a keyless spec-only preparation preflight (see run-arm.sh, EVAL_PREFLIGHT).

pass  : the run left its preparing phase without operator checks and reached its first provider request, which the placeholder
        credential turns into an authentication rejection; nothing is spent. Reaching the provider proves that no check between
        preparing and the first model call (e.g. planning capacity) refused the spec-only run.
fail  : the run stopped in preparing; failure_reason says why (e.g. D-EVAL-1 "missing or ambiguous behavioral criteria").
error : no readable run state, or non-zero spend (a placeholder credential must never be billed)."""
import json, re, sys, pathlib
AUTH = re.compile(r"no api key|invalid[_ ]api[_ ]key|incorrect api key|api key|unauthori[sz]ed|authentication|\b401\b", re.I)

def load(p):
    try:
        return json.loads(pathlib.Path(p).read_text())
    except (OSError, ValueError):
        return None

s = load(sys.argv[1])
if not isinstance(s, dict):  # --json output missing: fall back to the newest saved state
    states = sorted(pathlib.Path(sys.argv[2]).glob("*/state.json"), key=lambda p: p.stat().st_mtime)
    s = load(states[-1]) if states else None
if not isinstance(s, dict):
    print(json.dumps({"verdict": "error", "reason": "no readable run state"})); sys.exit(0)
usage = s.get("usage") or {}
cost = sum((u or {}).get("costUsd", 0) or 0 for u in usage.values())
calls = sum((u or {}).get("modelCalls", 0) or 0 for u in usage.values())
done = s.get("completedPhases") or []
prepared = "preparing" in done and s.get("phase") != "preparing"
reason = str(s.get("failureReason") or "")
reached_provider = s.get("failureClass") == "auth" or bool(AUTH.search(reason)) or bool(AUTH.search(json.dumps(s.get("lastError") or "")))
# Fusion's budget guard settles a request that returns no usage at its full reservation, so a 401 on the placeholder credential is
# recorded as up to one reservation (about $0.17 at 32k output) although the provider bills nothing for a rejected key.
# Only that case is tolerated; any other recorded cost, or more than one call, is an error.
settlement_only = s.get("failureClass") == "auth" and calls <= 1 and cost <= 0.25
verdict = "error" if cost > 0 and not settlement_only else ("pass" if prepared and reached_provider else "fail")
print(json.dumps({"verdict": verdict, "prepared": prepared, "phase_at_exit": s.get("phase"), "completed_phases": done,
                  "reached_provider": reached_provider, "outcome": s.get("outcome"), "failure_reason": s.get("failureReason"), "failure_class": s.get("failureClass"), "model_calls": calls, "recorded_cost_usd": cost, "recorded_cost_is_rejected_request_settlement": bool(cost > 0 and settlement_only)}))
