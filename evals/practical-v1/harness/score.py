#!/usr/bin/env python3
"""Independent acceptance scorer for evals/practical-v1.

Scores a delivered checkout by its behaviour. The sealed acceptance test is copied into a disposable copy of the checkout and run there, along with the upstream regression suite. Results map to functional requirements through the sealed requirement map.

    score.py --task F-FULL --checkout DIR --sealed SEALED_DIR [--pythonpath P] [--out result.json]

The scorer never edits the checkout, and the sealed files never enter it (the run uses a temporary copy).
Outcome classes:
  accepted       every requirement satisfied and the regression suite passes
  partial        at least one requirement satisfied (regression failures are reported alongside)
  rejected       no requirement satisfied
  harness_error  the acceptance run could not execute (collection or import failure, no report); this is never counted as a product failure
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path


def run(cmd: list[str], cwd: Path, env: dict[str, str], timeout: int = 900) -> tuple[int, str]:
    p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    return p.returncode, (p.stdout + p.stderr)[-20000:]


def pytest_cases(junit: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not junit.exists():
        return out
    for tc in ET.parse(junit).getroot().iter("testcase"):
        name = tc.get("name", "")
        status = "passed"
        for child in tc:
            if child.tag in ("failure", "error"):
                status = "failed"
            elif child.tag == "skipped":
                status = "skipped"
        out[name] = status
    return out


def node_cases(tap: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in tap.splitlines():
        s = line.strip()
        if s.startswith("ok ") or s.startswith("not ok "):
            ok = s.startswith("ok ")
            name = s.split(" - ", 1)[1] if " - " in s else s
            name = name.split(" # ")[0].strip()
            out[name] = "passed" if ok else "failed"
    return out


def base_name(case: str) -> str:
    return case.split("[", 1)[0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True)
    ap.add_argument("--checkout", required=True, type=Path)
    ap.add_argument("--sealed", required=True, type=Path)
    ap.add_argument("--pythonpath", default="")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()

    sealed = json.loads((a.sealed / "sealed-manifest.json").read_text())
    spec = sealed["tasks"][a.task]
    if "same_as" in spec:
        spec = sealed["tasks"][spec["same_as"]]
    work = Path(tempfile.mkdtemp(prefix=f"score-{a.task}-"))
    copy = work / "repo"
    shutil.copytree(a.checkout, copy, symlinks=True, ignore=shutil.ignore_patterns(".git", "__pycache__", ".pytest_cache"))
    hidden_src = a.sealed / spec["hidden"]
    dest = copy / spec["hidden_dest"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(hidden_src, dest)

    env = dict(os.environ)
    pp = [str(copy / p) for p in spec.get("pythonpath", [])] + ([a.pythonpath] if a.pythonpath else [])
    if pp:
        env["PYTHONPATH"] = os.pathsep.join(pp + ([env["PYTHONPATH"]] if env.get("PYTHONPATH") else []))
    for cmd in spec.get("setup", []):
        run(["bash", "-c", cmd], copy, env)

    result: dict = {"task": a.task, "checkout": str(a.checkout)}
    if spec["runner"] == "pytest":
        junit = work / "hidden.xml"
        code, log = run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-o", "addopts=", f"--junitxml={junit}", spec["hidden_dest"]], copy, env)
        cases = pytest_cases(junit)
        rjunit = work / "regression.xml"
        rargs = spec.get("regression_args", ["tests"])
        rcode, rlog = run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-o", "addopts=", f"--junitxml={rjunit}", *rargs, f"--deselect={spec['hidden_dest']}", "--ignore", spec["hidden_dest"]], copy, env)
        rcases = pytest_cases(rjunit)
    else:
        code, log = run(["node", "--test", "--test-reporter=tap", spec["hidden_dest"]], copy, env)
        cases = node_cases(log)
        rcode, rlog = run(["bash", "-c", spec["regression_cmd"]], copy, env)
        rcases = node_cases(rlog)

    if not cases:
        result.update(outcome="harness_error", detail="acceptance run produced no test results", log_tail=log[-3000:])
    else:
        reqs = {}
        for rid, tests in spec["requirements"].items():
            statuses = [s for c, s in cases.items() if base_name(c) in tests or c in tests]
            reqs[rid] = bool(statuses) and all(s == "passed" for s in statuses)
        satisfied = sum(reqs.values())
        regression_ok = rcode == 0 and bool(rcases) and not any(s == "failed" for s in rcases.values())
        outcome = "accepted" if satisfied == len(reqs) and regression_ok else ("partial" if satisfied else "rejected")
        result.update(
            outcome=outcome,
            requirements=reqs,
            requirements_satisfied=f"{satisfied}/{len(reqs)}",
            requirements_pct=round(100 * satisfied / len(reqs), 1),
            hidden_cases={"passed": sum(s == "passed" for s in cases.values()), "total": len(cases)},
            failed_cases=sorted(c for c, s in cases.items() if s != "passed"),
            regression={"exit": rcode, "passed": sum(s == "passed" for s in rcases.values()), "failed": sorted(c for c, s in rcases.items() if s == "failed"), "total": len(rcases)},
        )
    shutil.rmtree(work, ignore_errors=True)
    text = json.dumps(result, indent=2)
    if a.out:
        a.out.write_text(text + "\n")
    print(text)
    return 0 if result.get("outcome") != "harness_error" else 3


if __name__ == "__main__":
    sys.exit(main())
