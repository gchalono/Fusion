#!/usr/bin/env python3
"""direct-guard.py EVENTS_JSONL PID CEILING_USD PRICE_IN PRICE_CACHED PRICE_OUT
Follows the direct arm's `pi --mode json` event stream, sums the provider-reported usage and kills PID when the estimated cost reaches the ceiling.
It prints a final usage record. Unknown event shapes are tolerated: only objects carrying a `usage` dict with input/output token counts are summed."""
import json, os, signal, sys, time
path, pid, ceiling, p_in, p_cached, p_out = sys.argv[1], int(sys.argv[2]), *map(float, sys.argv[3:7])
tot = {"input": 0, "cached": 0, "output": 0, "messages": 0}
seen = 0; killed = False

def usage_objs(o):
    if isinstance(o, dict):
        u = o.get("usage")
        if isinstance(u, dict) and ("input" in u or "output" in u) and o.get("role") == "assistant":
            yield u
        for v in o.values():
            yield from usage_objs(v)
    elif isinstance(o, list):
        for v in o:
            yield from usage_objs(v)

counted = set()
while True:
    alive = True
    try:
        os.kill(pid, 0)
    except OSError:
        alive = False
    try:
        lines = open(path).read().splitlines()
    except OSError:
        lines = []
    for line in lines[seen:]:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") != "message_end":
            continue
        for u in usage_objs(ev):
            key = json.dumps(u, sort_keys=True) + str(seen)
            if key in counted:
                continue
            counted.add(key)
            tot["input"] += int(u.get("input", 0)); tot["cached"] += int(u.get("cacheRead", 0)); tot["output"] += int(u.get("output", 0)); tot["messages"] += 1
    seen = len(lines)
    cost = (tot["input"] * p_in + tot["cached"] * p_cached + tot["output"] * p_out) / 1e6
    if alive and cost >= ceiling and not killed:
        os.kill(pid, signal.SIGTERM); killed = True
    if not alive:
        print(json.dumps({**tot, "estimated_usd": round(cost, 4), "killed_at_ceiling": killed})); break
    time.sleep(1)
