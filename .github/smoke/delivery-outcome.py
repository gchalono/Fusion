"""Smoke job result from the run state, following the candidate's delivery contract.

FNXC:SpecOnlySmoke 2026-12-25-06:15:
Operator directive (successor-9 delivery contract): main's smoke job invokes the candidate's CLI with --pr --draft, so a successor-9 candidate delivers
an unverified draft pull request when review or verification did not succeed, but the job's last check still demanded the legacy outcome "success".
This control file (run from .smoke-control, like the scanner, so a candidate cannot change it) decides the job result:

- verified delivery (status.outcome "verified_delivery"): pass;
- unverified draft delivery ("unverified_delivery"): pass with an explicit warning and the outstanding items in the step summary; never reported as approved;
- execution failure, nothing delivered, or anything else: fail;
- a state without "status" (an engine before the contract): the former rule, pass only on outcome "success".

The classification is cross-checked against the state's own delivery fields, so a status that claims more than the record shows fails the job:
a verified delivery needs outcome success, an approval, deliveredAs "verified", a pull request URL, verification "passed" and review "approved"; an unverified delivery needs deliveredAs
"unverified", a pull request URL, no approval and a non-success outcome. Exit 0 = pass, 1 = fail.
"""
import json
import os
import sys


def classify(st: dict) -> tuple[int, str, list[str]]:
    """(exit code, log line, outstanding items) for one run state."""
    status = st.get("status")
    if not status:
        ok = st.get("outcome") == "success"
        return (0 if ok else 1), f"legacy state without status: outcome {st.get('outcome')}", []
    if not isinstance(status, dict):
        return 1, "::error title=Not delivered::run state has a malformed status field", []
    outcome = status.get("outcome")
    outstanding = [str(item) for item in (status.get("outstanding") or []) if item is not None] if isinstance(status.get("outstanding"), list) else []
    line = (f"delivery outcome {outcome}: execution {status.get('execution')}, verification {status.get('verification')}, "
            f"review {status.get('review')}, delivery {status.get('delivery')}")
    pr = st.get("prUrl")
    if outcome == "verified_delivery":
        problems = [p for p, bad in (
            ("run outcome is not success", st.get("outcome") != "success"),
            ("no approval is recorded", not st.get("approval")),
            ("deliveredAs is not verified", st.get("deliveredAs") != "verified"),
            ("no pull request was recorded", not pr),
            # FNXC:SpecOnlySmoke 2026-12-25-22:09: Artifex claims review: an approved run with no verification command (verification "not_run") or with the review skipped is labelled verified by the engine; this job, like the independent scoring rule, judges it verified only with verification passed and review approved.
            ("verification did not pass", status.get("verification") != "passed"),
            ("review is not approved", status.get("review") != "approved"),
        ) if bad]
        if problems:
            return 1, f"::error title=Inconsistent delivery record::{line}; status claims verified delivery but {'; '.join(problems)}", outstanding
        return 0, f"Verified delivery: {line}; pull request {pr}", outstanding
    if outcome == "unverified_delivery":
        problems = [p for p, bad in (
            ("an approval is recorded", bool(st.get("approval"))),
            ("review status is approved", status.get("review") == "approved"),
            ("run outcome is success", st.get("outcome") == "success"),
            ("deliveredAs is not unverified", st.get("deliveredAs") != "unverified"),
            ("no draft pull request was recorded", not pr or status.get("delivery") != "unverified_draft_pr"),
        ) if bad]
        if problems:
            return 1, f"::error title=Inconsistent delivery record::{line}; status claims unverified delivery but {'; '.join(problems)}", outstanding
        return 0, (f"::warning title=Unverified draft delivery::{line}; draft pull request {pr} is NOT approved and NOT verified; "
                   f"{len(outstanding)} outstanding item(s) in the step summary"), outstanding
    return 1, f"::error title=Not delivered::{line}", outstanding


def summary_text(code: int, line: str, outstanding: list[str], st: dict) -> str:
    outcome = (st.get("status") or {}).get("outcome") if isinstance(st.get("status"), dict) else None
    head = {"verified_delivery": "VERIFIED delivery", "unverified_delivery": "UNVERIFIED draft delivery (not approved)"}.get(outcome or "", "NOT delivered")
    text = f"### Fusion run: {head if code == 0 else 'job failed: ' + head}\n\n{line.split('::')[-1]}\n\n"
    if outstanding:
        text += "Outstanding:\n\n" + "".join(f"- {item}\n" for item in outstanding[:40])
        if len(outstanding) > 40:
            text += f"- ... {len(outstanding) - 40} more in report.md\n"
    return text


def main() -> int:
    try:
        st = json.load(open(sys.argv[1]))
    except (OSError, ValueError, IndexError) as error:
        print(f"::error title=Not delivered::run state unreadable: {type(error).__name__}")
        return 1
    if not isinstance(st, dict):
        print("::error title=Not delivered::run state is not an object")
        return 1
    code, line, outstanding = classify(st)
    print(line)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary and st.get("status"):
        with open(summary, "a") as f:
            f.write(summary_text(code, line, outstanding, st))
    return code


if __name__ == "__main__":
    sys.exit(main())
