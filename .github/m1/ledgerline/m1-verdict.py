"""
FNXC:M1LiveRun 2026-12-23-02:26:
Affirmative verdicts for the M1 workflow. Fails closed: anything missing, unparsable or not positively matching is a failure.
Run 51223296713 reported success although the engine refused to start (fn exit 2), because the workflow treated command completion and evidence collection as success.
Operator directive: a successful workflow requires affirmative evidence of successful execution and delivery.

  live EVIDENCE_DIR
    Success only when fn exited 0, the receipt says outcome=success at phase=done with a delivered commit and a gchalono/test-app pull request,
    GitHub reports that pull request as an open draft whose head is exactly the delivered commit from the test-app repository into main,
    the fn run record agrees, and the ledger shows committed spend within the ceiling, nothing pending and no overrun.
    It also requires (Claude-5 outcome audit): model calls and a non-empty exchange recording for this run, spend > 0 that the run state and a single-run ledger agree on,
    a non-empty change inside the source scope with an approved tree carrying the controller's behavioral evidence for every operator check,
    GitHub's delivered commit at exactly that tree on the run's base and branch, and a passing behavioral-acceptance.json bound to that commit and tree.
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
    calls = executed(ev, last, receipt.get("ledger"), run_id, committed)
    tree = completed(ev, last)
    delivered(ev, last, pr, commit, tree)
    probes = accepted(ev, commit, tree)
    return (f"success: run {run_id} executed {calls} model call(s), delivered {commit[:12]} (tree {tree[:12]}) as draft {url}, "
            f"behavioral acceptance passed {probes} probe(s); committed ${committed:.6f} of ${ceiling:g}")


# FNXC:M1LiveRun 2026-12-23-03:30:
# Claude-5 outcome audit (operator directive: success requires affirmative evidence of execution, a completed candidate, candidate-bound behavioral verification and verified delivery, with consistent receipts).
# The checks above accept a run whose state says success without proving any of those: zero model calls at $0, an empty recording, an empty or out-of-scope change,
# a delivered commit whose tree is not the approved and behaviorally verified tree, and no behavioral acceptance at all. Each helper below closes one of those paths, from the full RunState (`fn run --json`), never from the `fn run status` summary.
def executed(ev, state, ledger, run_id, committed):
    usage = state.get("usage")
    need(isinstance(usage, dict) and usage, "run state has no usage record: no evidence the assignment executed")
    calls = sum(u.get("modelCalls", 0) for u in usage.values() if isinstance(u, dict) and isinstance(u.get("modelCalls", 0), int))
    need(calls >= 1, f"run state records {calls} model calls: no evidence the assignment executed")
    rec = load(ev / "exchanges.json", "exchange recording")
    need(isinstance(rec, dict) and rec.get("schema") == "fusion-recorded-chat-v1" and rec.get("runId") == run_id,
         f"exchange recording is not this run's (schema={rec.get('schema') if isinstance(rec, dict) else None} runId={rec.get('runId') if isinstance(rec, dict) else None})")
    exchanges = rec.get("exchanges")
    need(isinstance(exchanges, list) and exchanges, "exchange recording holds no exchanges: no evidence a model request was answered")
    runs = ledger.get("runs") if isinstance(ledger, dict) else None
    need(isinstance(runs, dict) and set(runs) == {run_id}, f"ledger runs are {sorted(runs) if isinstance(runs, dict) else runs}, expected only {run_id}")
    need(committed > 0, "ledger records $0 committed: no billed model request")
    budget = state.get("budget")
    need(isinstance(budget, dict) and isinstance(budget.get("committedUsd"), (int, float)) and abs(budget["committedUsd"] - committed) <= 1e-6,
         f"run state committed spend {budget.get('committedUsd') if isinstance(budget, dict) else None} disagrees with the ledger's {committed}")
    need(budget.get("pendingUsd") == 0, f"run state pending spend is {budget.get('pendingUsd')}")
    return calls


def completed(ev, state):
    scope = load(ev / "effective-source-scope.json", "effective source scope")
    allowed = scope.get("changes") if isinstance(scope, dict) else None
    need(isinstance(allowed, dict) and allowed, "effective source scope has no permitted changes")
    files = state.get("filesChanged")
    need(isinstance(files, list) and files, "run state records no changed files: the candidate is unchanged")
    outside = sorted(f for f in files if f not in allowed)
    need(not outside, f"changed files outside the source scope: {outside}")
    approval = state.get("approval")
    tree = approval.get("tree") if isinstance(approval, dict) else None
    need(isinstance(tree, str) and SHA.fullmatch(tree), "run state has no approved tree: the candidate was not approved")
    evidence = state.get("behaviorEvidence")
    need(isinstance(evidence, dict) and evidence.get("tree") == tree,
         f"controller behavioral evidence is not bound to the approved tree ({evidence.get('tree') if isinstance(evidence, dict) else None} != {tree})")
    need(evidence.get("policyDigest") and evidence.get("policyDigest") == state.get("scopeDigest"), "controller behavioral evidence is not bound to this source scope")
    checks = scope.get("checks")
    need(isinstance(checks, list) and checks, "effective source scope has no behavioral checks")
    observed = {o.get("criterion") for o in evidence.get("observations") or [] if isinstance(o, dict)}
    missing = [c.get("criterion") for c in checks if not isinstance(c, dict) or c.get("criterion") not in observed]
    need(not missing, f"controller behavioral evidence has no observation for: {missing}")
    return tree


def delivered(ev, state, pr, commit, tree):
    obj = load(ev / "delivered-commit.json", "delivered-commit.json (GitHub's view of the delivered commit)")
    need(isinstance(obj, dict) and obj.get("sha") == commit, f"delivered commit record is for {obj.get('sha') if isinstance(obj, dict) else None}, not {commit}")
    need(obj.get("tree") == tree, f"delivered commit tree {obj.get('tree')} is not the approved, behaviorally verified tree {tree}")
    ws = state.get("workspace")
    base = ws.get("baseCommit") if isinstance(ws, dict) else None
    need(isinstance(base, str) and SHA.fullmatch(base) and obj.get("parents") == [base],
         f"delivered commit parents {obj.get('parents')} are not exactly the run's base {base}")
    branch = ws.get("branch")
    need(isinstance(branch, str) and branch and pr.get("headRef") == branch, f"pull request head branch {pr.get('headRef')} is not the run's branch {branch}")


ACCEPTANCE_SCHEMA = "fusion-m1-behavioral-acceptance-v1"


def accepted(ev, commit, tree):
    # Written by the workflow's credential-free behavioral acceptance step against the delivered PR head; the engine's own evidence above is not a substitute.
    acc = load(ev / "behavioral-acceptance.json", "behavioral-acceptance.json (candidate-bound behavioral verification of the delivered commit)")
    need(isinstance(acc, dict) and acc.get("schema") == ACCEPTANCE_SCHEMA, f"behavioral acceptance schema is {acc.get('schema') if isinstance(acc, dict) else None}")
    need(acc.get("commit") == commit and acc.get("tree") == tree,
         f"behavioral acceptance verified {acc.get('commit')} (tree {acc.get('tree')}), not the delivered {commit} (tree {tree})")
    probes = acc.get("probes")
    need(isinstance(probes, list) and probes, "behavioral acceptance ran no probes")
    bad = [(p.get("id"), p.get("verdict")) if isinstance(p, dict) else (None, p) for p in probes if not (isinstance(p, dict) and p.get("verdict") == "pass")]
    need(not bad, f"behavioral acceptance probes did not all pass: {bad}")
    need(acc.get("verdict") == "pass", f"behavioral acceptance verdict is {acc.get('verdict')}")
    return len(probes)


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
