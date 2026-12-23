"""
FNXC:M1BehaviorChecks 2026-12-23-01:18:
Operator directive (2026-12-23): add three operator-controlled behavioral checks derived only from the public SPEC (health endpoint, unknown-route JSON error, registration and subsequent authentication),
with generated-input properties and trusted reference outputs, so the candidate engine's behavioralContract accepts the scope and approval distinguishes correct general implementations from unchanged, hardcoded and incorrect ones.
No protected acceptance material is read or reproduced. SPEC.md, the scope task, baseCommit, baseFiles and changes are unchanged; only `checks` is added.
Each probe is _harness.mjs (exports stripped) followed by the check body, so the scope carries one self-contained private program per check.
The base is the empty tree, so every base control prints "no-app".
Usage: python3 -I build-scope.py <ledgerline-dir>   (rewrites <dir>/source-scope.json deterministically)
"""
import json, pathlib, re, subprocess, sys

d = pathlib.Path(sys.argv[1]); c = d / "checks"
harness = re.sub(r"^export ", "", (c / "_harness.mjs").read_text(encoding="utf-8"), flags=re.M)
BEFORE = "no-app\n"
SUCCESS = "register:201 login:200 token dup:409 wrong:401 authed:200 empty forged:401 missing:401\n"
CHECKS = [
  ("GET /health returns 200 with body {\"status\": \"ok\"}, including under concurrent requests, on the PORT the operator sets", "health",
   [(["1"], "health 1/1\n"), (["9"], "health 9/9\n")],
   [{"int": [1, 48]}], 8),
  ("A request to an unknown route returns 404 with the exact JSON error shape {\"error\": {\"code\": string, \"message\": string}}", "unknown-route",
   [(["GET", "/", "1001"], "GET /zq1001 404 json-error\n"), (["POST", "/api/", "2002"], "POST /api/zq2002 404 json-error\n"),
    (["DELETE", "/v1/", "3003"], "DELETE /v1/zq3003 404 json-error\n")],
   [{"oneOf": ["GET", "POST", "PUT", "DELETE", "PATCH"]}, {"oneOf": ["/", "/api/", "/v1/", "/api/v2/"]}, {"int": [1, 999999]}], 12),
  ("Registration validates email and password length, never returns the password, rejects duplicates; login issues a token that authenticates /api/expenses while missing or forged tokens are rejected", "register-login",
   [(["4242", "12", "valid"], SUCCESS), (["5151", "12", "no-at"], "register:400 login:401\n"),
    (["6363", "5", "valid"], "register:400 login:401\n"), (["7171", "10", "valid-plus"], SUCCESS)],
   [{"int": [1, 999999]}, {"int": [1, 40]}, {"oneOf": ["valid", "valid-plus", "no-at", "empty-local", "space-in-local"]}], 12),
]
checks = []
for criterion, name, cases, args, count in CHECKS:
    reference = (c / f"{name}.reference.py").read_text(encoding="utf-8")
    probe = harness + "\n" + (c / f"{name}.probe.mjs").read_text(encoding="utf-8")
    for argv, expected in cases:  # the engine refuses a reference that disagrees with its own cases; refuse here first
        out = subprocess.run([sys.executable, "-I", "-S", "-B", str(c / f"{name}.reference.py"), *argv], capture_output=True, text=True, check=True).stdout
        if out != expected: sys.exit(f"{name}: reference gives {out!r} for {argv}, case says {expected!r}")
    checks.append({"criterion": criterion, "entry": "server.js", "probe": {"runtime": "node", "source": probe},
                   "cases": [{"argv": a, "before": BEFORE, "expected": e} for a, e in cases],
                   "property": {"reference": reference, "args": args, "count": count}})
scope_path = d / "source-scope.json"
scope = json.loads(scope_path.read_text(encoding="utf-8"))
scope["checks"] = checks
scope_path.write_text(json.dumps(scope, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"wrote {scope_path} with {len(checks)} checks")
