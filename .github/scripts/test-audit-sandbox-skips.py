#!/usr/bin/env python3
"""
FNXC:SandboxQualifiedCI 2026-12-22-23:47:
Negative and positive controls for audit-sandbox-skips.py, run before the audit itself on every qualified shard.
A sandbox-related skip fails; a platform-inapplicable skip passes only while its re-checked host condition holds; missing results fail; ordinary skips are listed but do not fail.
"""
import importlib.util, json, os, pathlib, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("audit", HERE / "audit-sandbox-skips.py")
audit = importlib.util.module_from_spec(spec); spec.loader.exec_module(audit)

UNSHARE_SKIP = ("packages/engine/src/autonomous-run/__tests__/sandbox.test.ts",
                "sandboxSelfTest on a host with working user namespaces (none) accepts the isolating backend whether its fixture sits under /tmp or outside it")
DARWIN_SKIP = ("packages/engine/src/__tests__/sandbox/sandbox-exec-backend.test.ts",
               "SandboxExecBackend runs real sandbox-exec hello integration")
BWRAP_SKIP = ("packages/engine/src/autonomous-run/__tests__/sandbox.test.ts",
              "sandboxSelfTest positive control on the detected bwrap backend (host: none) accepts the isolating bwrap backend whether its fixture sits under /tmp or outside it")
ORDINARY_SKIP = ("packages/core/src/__tests__/task-list-format.test.ts", "dist barrel re-exports helpers")

def run(cases, conditions=None, write=True):
    with tempfile.TemporaryDirectory() as d:
        root = pathlib.Path(d)
        if write:
            (root / "packages/engine/.timings").mkdir(parents=True)
            results = [{"name": str(root / f), "assertionResults": [{"status": st, "fullName": t, "title": t}]} for f, t, st in cases]
            (root / "packages/engine/.timings/timings-shard1-x.json").write_text(json.dumps({"testResults": results}))
        saved = dict(audit.CONDITIONS)
        if conditions: audit.CONDITIONS.update(conditions)
        cwd = os.getcwd(); os.chdir(root)
        argv = sys.argv; sys.argv = ["audit", "shard-1", str(root / "out.json")]
        try:
            import contextlib, io
            with contextlib.redirect_stdout(io.StringIO()):
                rc = audit.main()
            return rc, json.loads((root / "out.json").read_text())
        finally:
            sys.argv = argv; os.chdir(cwd); audit.CONDITIONS.clear(); audit.CONDITIONS.update(saved)

yes, no = (lambda: True), (lambda: False)
checks = []
def check(name, cond): checks.append((name, cond)); print(("PASS " if cond else "FAIL ") + name)

rc, r = run([(*ORDINARY_SKIP, "skipped"), ("packages/engine/src/a.test.ts", "passes", "passed")])
check("ordinary skip is listed and does not fail", rc == 0 and r["skipped"] == 1 and r["sandboxRelatedSkipped"] == 0)
rc, r = run([(*BWRAP_SKIP, "skipped")])
check("skipped bwrap positive control fails the audit", rc == 1 and r["sandboxRelatedSkipped"] == 1)
rc, r = run([(*UNSHARE_SKIP, "skipped")], {"raw-userns-refused": yes})
check("unshare control accepted while raw userns is refused", rc == 0 and r["platformInapplicableAccepted"] == 1)
rc, r = run([(*UNSHARE_SKIP, "skipped")], {"raw-userns-refused": no})
check("unshare control fails where raw userns works", rc == 1 and r["sandboxRelatedSkipped"] == 1)
rc, r = run([(*DARWIN_SKIP, "skipped")], {"not-darwin": yes})
check("sandbox-exec skip accepted off macOS", rc == 0 and r["platformInapplicableAccepted"] == 1)
rc, r = run([(*DARWIN_SKIP, "skipped")], {"not-darwin": no})
check("sandbox-exec skip fails on macOS", rc == 1)
rc, r = run([("packages/engine/src/__tests__/sandbox/sandbox-exec-backend.test.ts", "SandboxExecBackend some other case", "skipped")], {"not-darwin": yes})
check("allowlist is title-exact: another case in the same file still fails", rc == 1)
rc, r = run([], write=False)
check("no result files fails", rc == 1 and r["resultFiles"] == 0)
sys.exit(0 if all(c for _, c in checks) else 1)
