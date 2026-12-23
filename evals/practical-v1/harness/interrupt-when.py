#!/usr/bin/env python3
"""interrupt-when.py RUNS_DIR PID — send SIGTERM to PID once, the first time the newest run's state.json shows phase "implement"
with "plan" among the completed phases and at least one recorded coder turn. Writes interrupt.json next to RUNS_DIR."""
import json, os, signal, sys, time
from pathlib import Path
runs, pid = Path(sys.argv[1]), int(sys.argv[2])
deadline = time.time() + 3600
while time.time() < deadline:
    try:
        os.kill(pid, 0)
    except OSError:
        print(json.dumps({"interrupted": False, "reason": "run ended before the trigger"})); sys.exit(1)
    dirs = sorted((d for d in runs.iterdir() if (d / "state.json").exists()), key=lambda d: d.stat().st_mtime) if runs.exists() else []
    if dirs:
        try:
            s = json.loads((dirs[-1] / "state.json").read_text())
        except (OSError, ValueError):
            s = {}
        coder_turns = sum(1 for t in s.get("turns") or [] if t.get("role") == "coder")
        if s.get("phase") == "implement" and "plan" in (s.get("completedPhases") or []) and coder_turns >= 1:
            os.kill(pid, signal.SIGTERM)
            rec = {"interrupted": True, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "run": dirs[-1].name, "phase": s.get("phase"), "coder_turns": coder_turns}
            (runs.parent / "interrupt.json").write_text(json.dumps(rec) + "\n"); print(json.dumps(rec)); sys.exit(0)
    time.sleep(2)
print(json.dumps({"interrupted": False, "reason": "trigger deadline"})); sys.exit(1)
