#!/usr/bin/env python3
"""
FNXC:SandboxQualifiedCI 2026-12-22-18:56:
Workstream A acceptance requires zero sandbox-related skips in the integrated engine shards.
Read the per-package vitest JSON results a shard wrote under .timings/, list every skipped case, and exit non-zero when a sandbox-related case was skipped or when no result file exists (absent evidence is never a pass).
Prints only test file paths and titles; never environment values.

FNXC:SandboxQualifiedCI 2026-12-22-23:47:
A sandbox-related skip may be accepted only through PLATFORM_INAPPLICABLE: an exact file, a title pattern, a host condition this script re-checks itself, and a written reason.
An entry whose condition does not hold on the auditing host is not applied, so the same skip fails the audit on a host where the test could have run.
Every accepted skip is listed with its reason; acceptance is never silent.
"""
import glob, json, os, pathlib, re, subprocess, sys

def raw_userns_refused() -> bool:
    """True when raw unprivileged user namespaces are refused here (the qualified host's AppArmor policy). Same probe as sandbox.test.ts."""
    for exe in ("/usr/bin/unshare", "/bin/unshare"):
        if os.path.exists(exe):
            try:
                return subprocess.run([exe, "--user", "--map-root-user", "--mount", "--net", "--pid", "--fork", "--", "/bin/true"],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10).returncode != 0
            except (OSError, subprocess.TimeoutExpired):
                return True
    return True

CONDITIONS = {
    "raw-userns-refused": raw_userns_refused,
    "not-darwin": lambda: sys.platform != "darwin",
}

PLATFORM_INAPPLICABLE = [
    {"file": "packages/engine/src/autonomous-run/__tests__/sandbox.test.ts",
     "title": re.compile(r"^sandboxSelfTest on a host with working user namespaces \(none\) "),
     "condition": "raw-userns-refused",
     "reason": "Positive control for the raw `unshare` backend. The qualified host refuses raw unprivileged user namespaces by AppArmor policy, so that backend cannot be selected there; the same control runs against the selected bwrap backend in 'sandboxSelfTest positive control on the detected bwrap backend'."},
    {"file": "packages/engine/src/__tests__/sandbox/sandbox-exec-backend.test.ts",
     "title": re.compile(r"^SandboxExecBackend runs real sandbox-exec hello integration$"),
     "condition": "not-darwin",
     "reason": "macOS sandbox-exec backend; it does not exist on Linux runners. No Linux protection is claimed for it, and no macOS runner is part of this CI."},
]

def accepted(entry: dict) -> dict | None:
    for rule in PLATFORM_INAPPLICABLE:
        if entry["file"] == rule["file"] and rule["title"].search(entry["title"]) and CONDITIONS[rule["condition"]]():
            return {"condition": rule["condition"], "reason": rule["reason"]}
    return None

SANDBOX = re.compile(r"sandbox|bwrap|bubblewrap|cgroup|delegation|namespace|unshare|worker-limits|run-admission|child-network|apparmor", re.I)
SKIPPED = {"skipped", "pending", "todo", "disabled"}

def rel(name: str) -> str:
    r = os.path.relpath(name) if os.path.isabs(name) else name
    return name if r.startswith("..") else r

def main() -> int:
    check, out = sys.argv[1], pathlib.Path(sys.argv[2])
    shard = check.removeprefix("shard-")
    patterns = [f"{d}/.timings/timings-shard{shard}-*.json" for d in (".", "packages/*", "plugins/*", "plugins/examples/*")]
    files = sorted({f for p in patterns for f in glob.glob(p)})
    total, skipped = 0, []
    for f in files:
        try:
            data = json.loads(pathlib.Path(f).read_text())
        except (OSError, ValueError) as e:
            print(f"unreadable result {f}: {e}")
            continue
        for suite in data.get("testResults", []):
            name = suite.get("name", "")
            for a in suite.get("assertionResults", []):
                total += 1
                if a.get("status") in SKIPPED:
                    title = a.get("fullName") or " > ".join([*a.get("ancestorTitles", []), a.get("title", "")])
                    skipped.append({"file": rel(name), "title": title, "status": a.get("status"),
                                    "sandboxRelated": bool(SANDBOX.search(name) or SANDBOX.search(title))})
    for s in skipped:
        if s["sandboxRelated"]:
            s["accepted"] = accepted(s)
    sandbox = [s for s in skipped if s["sandboxRelated"] and not s.get("accepted")]
    allowed = [s for s in skipped if s.get("accepted")]
    report = {"schema": "fusion-shard-skip-audit-v1", "check": check, "resultFiles": len(files), "cases": total,
              "skipped": len(skipped), "sandboxRelatedSkipped": len(sandbox), "platformInapplicableAccepted": len(allowed), "skippedCases": skipped,
              "pass": bool(files) and total > 0 and not sandbox}
    out.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"### Skip audit {check}\n")
    print(f"result files {len(files)}, cases {total}, skipped {len(skipped)}, sandbox-related skipped {len(sandbox)}, platform-inapplicable accepted {len(allowed)}\n")
    for s in skipped:
        tag = "**ACCEPTED (platform-inapplicable)** " if s.get("accepted") else "**SANDBOX** " if s["sandboxRelated"] else ""
        print(f"- {tag}{s['status']}: `{s['file']}` {s['title']}")
        if s.get("accepted"):
            print(f"  - condition `{s['accepted']['condition']}` holds on this host: {s['accepted']['reason']}")
    if not files or total == 0:
        print("\nNo vitest result was written for this shard; refusing to report zero skips.")
    return 0 if report["pass"] else 1

if __name__ == "__main__":
    sys.exit(main())
