"""
FNXC:M1BIndependentAcceptance 2026-12-23-07:58:
Operator directive (M1-B): the M1-B result requires, in addition to every M1 verdict (m1-verdict.py live: execution, completed in-scope candidate, supervised operator-check acceptance, draft PR delivery, spending),
a passing independent black-box acceptance of exactly the delivered commit and tree (checks/independent-acceptance.mts), which the coding and review agents never see.
The acceptance gate itself is proven before any approval: the corrected control passes, and the unmodified M1 run 51277139284 application fails on each defect confirmed in that run.
Usage:
  m1b-verdict.py independent INDEPENDENT_JSON DELIVERED_COMMIT DELIVERED_TREE
  m1b-verdict.py controls RESULTS_DIR     (corrected.json/.exit must pass; defective-51277139284.json/.exit must fail on every DEFECT_IDS entry)
"""
import json, pathlib, sys

SCHEMA = "fusion-m1b-independent-acceptance-v1"
# The four defects confirmed in M1 run 51277139284 (DealSpec#23 7984438293) plus the repeatability failure of its tests.
DEFECT_IDS = ["body-over-64kb-413", "register-body-null-400", "create-body-null-400", "patch-body-null-400", "patch-cannot-change-id-or-owner", "npm-test-repeatable"]


class Refused(Exception):
    pass


def need(cond, msg):
    if not cond:
        raise Refused(msg)


def load(path):
    p = pathlib.Path(path)
    need(p.is_file(), f"{p.name} missing")
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except ValueError as e:
        raise Refused(f"{p.name} is not JSON: {e}")


def independent(path, commit, tree):
    acc = load(path)
    need(isinstance(acc, dict) and acc.get("schema") == SCHEMA, f"independent acceptance schema is {acc.get('schema') if isinstance(acc, dict) else None}")
    need(acc.get("commit") == commit and acc.get("tree") == tree, f"independent acceptance verified {acc.get('commit')} (tree {acc.get('tree')}), not the delivered {commit} (tree {tree})")
    results = acc.get("results")
    need(isinstance(results, list) and results, "independent acceptance reported no results")
    need(isinstance(acc.get("required"), int) and len(results) >= acc["required"], f"independent acceptance reported {len(results)} of {acc.get('required')} required checks")
    need(not acc.get("missing"), f"independent acceptance is missing checks: {acc.get('missing')}")
    bad = [r.get("id") for r in results if not (isinstance(r, dict) and r.get("ok") is True)]
    need(not bad, f"independent acceptance checks failed: {bad}")
    need(acc.get("verdict") == "pass" and acc.get("exitCode") == 0 and not acc.get("timedOut"), f"independent acceptance verdict is {acc.get('verdict')} (exit {acc.get('exitCode')}, timedOut {acc.get('timedOut')})")
    return f"independent acceptance: {len(results)} black-box checks passed on {commit[:12]} (real HTTP, restart persistence, M1 #5 defect checks, repeatable tests)"


def controls(results_dir):
    d = pathlib.Path(results_dir)
    good = load(d / "corrected.json")
    need((d / "corrected.exit").read_text().strip() == "0" and good.get("verdict") == "pass" and not good.get("failed") and not good.get("missing"),
         f"the corrected control did not pass independent acceptance: failed {good.get('failed')} missing {good.get('missing')}")
    bad = load(d / "defective-51277139284.json")
    need((d / "defective-51277139284.exit").read_text().strip() != "0" and bad.get("verdict") == "fail", "the M1 #5 application passed independent acceptance")
    by_id = {r.get("id"): r.get("ok") for r in bad.get("results") or []}
    undetected = [i for i in DEFECT_IDS if by_id.get(i) is not False]
    need(not undetected, f"independent acceptance did not detect M1 #5 defects: {undetected}")
    return f"controls: corrected control passes all {good.get('required')} checks; the M1 #5 application fails on {len(DEFECT_IDS)} confirmed defect checks"


def main(argv):
    try:
        if argv[:1] == ["independent"] and len(argv) == 4:
            msg = independent(*argv[1:])
        elif argv[:1] == ["controls"] and len(argv) == 2:
            msg = controls(argv[1])
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except Refused as e:
        print(f"::error::M1-B independent acceptance verdict: FAILED: {e}")
        return 1
    print(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
