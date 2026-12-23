"""
FNXC:M1LiveRun 2026-12-23-04:08:
Operator directive: compare individual failing test identities against the unchanged baseline, not aggregate counts.
Usage: failing-identities.py BASE.json CANDIDATE.json OUT.txt (vitest --reporter=json outputs). Exits 1 when the candidate fails a test identity that passes or is absent at base.
"""
import json, sys
def load(path):
    d = json.load(open(path, encoding="utf-8")); status = {}
    for f in d.get("testResults", []):
        name = f["name"].split("/packages/engine/")[-1]
        for a in f.get("assertionResults", []): status[f"{name} > {a['fullName']}"] = a["status"]
        if not f.get("assertionResults") and f.get("status") == "failed": status[f"{name} > <file failed to load>"] = "failed"
    return status
base, cand = load(sys.argv[1]), load(sys.argv[2])
bf = {k for k, v in base.items() if v == "failed"}; cf = {k for k, v in cand.items() if v == "failed"}
new = sorted(cf - bf); fixed = sorted(bf - cf)
lines = [f"base: {sum(v=='passed' for v in base.values())} passed, {len(bf)} failed", f"candidate: {sum(v=='passed' for v in cand.values())} passed, {len(cf)} failed",
         f"new failing identities: {len(new)}", *("NEW " + x for x in new), f"no longer failing: {len(fixed)}", *("FIXED " + x for x in fixed),
         "still failing at both: " + str(len(bf & cf)), *("BOTH " + x for x in sorted(bf & cf))]
open(sys.argv[3], "w", encoding="utf-8").write("\n".join(lines) + "\n"); print("\n".join(lines[:3 + len(new) + 1]))
sys.exit(1 if new else 0)
