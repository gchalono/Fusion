#!/usr/bin/env python3
"""
FNXC:SandboxQualifiedCI 2026-12-22-18:56:
Workstream A acceptance requires zero sandbox-related skips in the integrated engine shards.
Read the per-package vitest JSON results a shard wrote under .timings/, list every skipped case, and exit non-zero when a sandbox-related case was skipped or when no result file exists (absent evidence is never a pass).
Prints only test file paths and titles; never environment values.
"""
import glob, json, os, pathlib, re, sys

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
    sandbox = [s for s in skipped if s["sandboxRelated"]]
    report = {"schema": "fusion-shard-skip-audit-v1", "check": check, "resultFiles": len(files), "cases": total,
              "skipped": len(skipped), "sandboxRelatedSkipped": len(sandbox), "skippedCases": skipped,
              "pass": bool(files) and total > 0 and not sandbox}
    out.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"### Skip audit {check}\n")
    print(f"result files {len(files)}, cases {total}, skipped {len(skipped)}, sandbox-related skipped {len(sandbox)}\n")
    for s in skipped:
        print(f"- {'**SANDBOX** ' if s['sandboxRelated'] else ''}{s['status']}: `{s['file']}` {s['title']}")
    if not files or total == 0:
        print("\nNo vitest result was written for this shard; refusing to report zero skips.")
    return 0 if report["pass"] else 1

if __name__ == "__main__":
    sys.exit(main())
