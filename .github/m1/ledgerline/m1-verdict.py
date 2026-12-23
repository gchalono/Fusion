"""
FNXC:M1LiveRun 2026-12-23-02:26:
Affirmative verdicts for the M1 workflow. Fails closed: anything missing, unparsable or not positively matching is a failure.
Run 51223296713 reported success although the engine refused to start (fn exit 2), because the workflow treated command completion and evidence collection as success.
Operator directive: a successful workflow requires affirmative evidence of successful execution and delivery.

  live EVIDENCE_DIR
    Success only when fn exited 0, the receipt says outcome=success at phase=done with a delivered commit and a gchalono/test-app pull request,
    GitHub reports that pull request as an open draft whose head is exactly the delivered commit from the test-app repository into main,
    the fn run record agrees, and the ledger shows committed spend within the ceiling, nothing pending and no overrun.
    Env: TEST_APP, MAX_COST_USD.

  preflight EXIT_CODE RUN_JSON LEDGER RECORDING RUNS_DIR
    The credential-free run of the exact live command (dummy key, sub-request ceiling) must pass every startup prerequisite and stop at the first reservation:
    outcome=budget_exhausted with FUSION_BUDGET_EXHAUSTED at phase=planning, a refusal counted, $0 everywhere,
    an initialized ledger (regular file, one link, outside the runs directory) holding this run with $0, and an opened exchange recording for this run with no exchanges.

Writes nothing; prints one line per check and exits 1 on the first failure.
"""
import json, os, pathlib, re, sys

SHA = re.compile(r"[0-9a-f]{40}")


class Refused(Exception):
    pass


def need(cond, msg):
    if not cond:
        raise Refused(msg)


def load(path, what):
    p = pathlib.Path(path)
    need(p.is_file() and not p.is_symlink(), f"{what} missing ({p.name})")
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except ValueError as e:
        raise Refused(f"{what} is not valid JSON ({e})")


def ledger_entry(ledger, run_id):
    runs = ledger.get("runs") if isinstance(ledger, dict) else None
    need(isinstance(runs, dict), "ledger has no runs table")
    need(run_id in runs and isinstance(runs[run_id], dict), f"ledger has no entry for run {run_id}")
    return runs[run_id]


def live(ev_dir, env):
    ev = pathlib.Path(ev_dir)
    test_app, ceiling = env["TEST_APP"], float(env["MAX_COST_USD"])
    code = ev / "fn-exit-code"
    need(code.is_file(), "fn-exit-code missing: the billable command did not record an exit")
    rc = code.read_text().strip()
    need(rc == "0", f"fn exited {rc or '(empty)'}")
    receipt = load(ev / "m1-receipt.json", "receipt")
    need(receipt.get("fnExitCode") == "0", f"receipt records fn exit {receipt.get('fnExitCode')}")
    need(receipt.get("outcome") == "success", f"receipt outcome is {receipt.get('outcome')}, not success")
    need(receipt.get("phase") == "done", f"receipt phase is {receipt.get('phase')}, not done")
    run_id = receipt.get("runId")
    need(isinstance(run_id, str) and run_id, "receipt names no run")
    commit = receipt.get("deliveredCommit")
    need(isinstance(commit, str) and SHA.fullmatch(commit), f"receipt has no delivered commit ({commit})")
    url = receipt.get("pullRequestUrl")
    need(isinstance(url, str) and re.fullmatch(rf"https://github\.com/{re.escape(test_app)}/pull/[0-9]+", url), f"receipt has no {test_app} pull request ({url})")
    run_files = sorted(ev.glob("run-[0-9].json"))
    need(run_files, "no fn run record (run-N.json)")
    last = load(run_files[-1], run_files[-1].name)
    need(last.get("runId") == run_id and last.get("outcome") == "success" and last.get("commit") == commit,
         f"{run_files[-1].name} disagrees with the receipt (runId={last.get('runId')} outcome={last.get('outcome')} commit={last.get('commit')})")
    pr = load(ev / "pull-request.json", "pull-request.json (GitHub's view of the delivered pull request)")
    need(pr.get("url") == url, f"pull request URL {pr.get('url')} is not the receipt's {url}")
    need(pr.get("draft") is True, "pull request is not a draft")
    need(pr.get("state") == "open", f"pull request state is {pr.get('state')}")
    need(pr.get("head") == commit, f"pull request head {pr.get('head')} is not the delivered commit {commit}")
    need(pr.get("headRepo") == test_app, f"pull request head repository is {pr.get('headRepo')}")
    need(pr.get("base") == "main", f"pull request base is {pr.get('base')}")
    entry = ledger_entry(receipt.get("ledger"), run_id)
    committed, pending = entry.get("committedUsd"), entry.get("pendingUsd")
    need(isinstance(committed, (int, float)) and 0 <= committed <= ceiling, f"ledger committed spend {committed} is outside [0, {ceiling}]")
    need(pending == 0, f"ledger pending spend is {pending}")
    need(not entry.get("overrunUsd"), f"ledger records an overrun of {entry.get('overrunUsd')}")
    return f"success: run {run_id} delivered {commit[:12]} as draft {url}; committed ${committed:.6f} of ${ceiling:g}"


def preflight(rc, run_json, ledger_path, recording_path, runs_dir):
    need(int(rc) != 0, "fn exited 0 under a sub-request ceiling: the spending guard did not refuse")
    run = load(run_json, "preflight run record")
    reason = run.get("failureReason") or ""
    need(run.get("outcome") == "budget_exhausted" and "FUSION_BUDGET_EXHAUSTED" in reason,
         f"a startup prerequisite refused before the first reservation: outcome={run.get('outcome')} reason={reason[:500]!r}")
    need(run.get("phase") == "planning", f"refusal at phase {run.get('phase')}, not planning")
    budget = run.get("budget") or {}
    need(budget.get("refused", 0) >= 1, "no refused reservation recorded")
    need(budget.get("committedUsd") == 0 and budget.get("pendingUsd") == 0, f"run budget not zero: {budget}")
    usage_cost = sum((u or {}).get("costUsd", 0) for u in (run.get("usage") or {}).values())
    need(usage_cost == 0, f"usage cost {usage_cost}")
    run_id = run.get("runId")
    need(isinstance(run_id, str) and run_id, "run record names no run")
    lp = pathlib.Path(ledger_path)
    need(lp.is_file() and not lp.is_symlink() and os.stat(lp).st_nlink == 1, "ledger was not initialized as a regular single-link file")
    real_ledger, real_runs = os.path.realpath(lp), os.path.realpath(runs_dir)
    need(not (real_ledger + "/").startswith(real_runs + "/"), "ledger is inside the runs directory")
    ledger = load(lp, "ledger")
    need(set(ledger.get("runs", {})) == {run_id}, f"ledger runs are {sorted(ledger.get('runs', {}))}, expected only {run_id}")
    entry = ledger_entry(ledger, run_id)
    need(entry.get("committedUsd") == 0 and entry.get("pendingUsd") == 0, f"ledger entry not zero: {entry}")
    rec = load(recording_path, "exchange recording")
    need(rec.get("schema") == "fusion-recorded-chat-v1" and rec.get("runId") == run_id, "exchange recording was not opened for this run")
    need(rec.get("exchanges") == [], f"exchange recording holds {len(rec.get('exchanges') or [])} exchange(s); no request may be sent")
    return f"preflight: run {run_id} passed every startup prerequisite, ledger initialized at $0, refused at the first reservation (phase planning)"


def main(argv, env):
    try:
        if argv[:1] == ["live"] and len(argv) == 2:
            msg = live(argv[1], env)
        elif argv[:1] == ["preflight"] and len(argv) == 6:
            msg = preflight(*argv[1:])
        else:
            print("usage: m1-verdict.py live EV_DIR | preflight EXIT_CODE RUN_JSON LEDGER RECORDING RUNS_DIR", file=sys.stderr)
            return 2
    except Refused as e:
        print(f"::error::M1 {argv[0]} verdict: FAILED: {e}")
        return 1
    print(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
