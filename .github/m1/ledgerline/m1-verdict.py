"""
FNXC:M1LiveRun 2026-12-23-02:26:
Affirmative verdicts for the M1 workflow. Fails closed: anything missing, unparsable or not positively matching is a failure.
Run 51223296713 reported success although the engine refused to start (fn exit 2), because the workflow treated command completion and evidence collection as success.
Operator directive: a successful workflow requires affirmative evidence of execution, behavioral acceptance and delivery; GitHub workflow completion alone is not proof.

FNXC:M1LiveRun 2026-12-23-03:01:
Consolidated with Claude-5's outcome audit (gchalono/Fusion#110): execution, completed-candidate and delivered-commit checks, receipts from the full RunState,
and one behavioral-acceptance contract (schema fusion-m1-behavioral-acceptance-v1) shared by checks/acceptance.mts, this verdict and the tests.

  delivery EVIDENCE_DIR            (end of the m1-run job; Env: TEST_APP, MAX_COST_USD)
    fn exited 0; the receipt (built from the run's full state.json) says outcome=success at phase=done with a delivered commit and a test-app pull request; the fn run record agrees;
    execution: model calls >= 1, a non-empty exchange recording for this run, committed spend > 0 that the run state and a single-run ledger agree on, within the ceiling, nothing pending, no overrun;
    candidate: a non-empty change inside the effective source scope, an approved tree, and the controller's behavioral evidence bound to that tree and scope with every observation matching
    (one per fixed case and at least property.count generated per operator criterion);
    delivery: GitHub's open draft PR from test-app into main at exactly the delivered commit on the run's branch, and GitHub's delivered commit at exactly the approved tree with the run's base as its only parent.

  live EVIDENCE_DIR                (final m1-verdict job, after m1-acceptance; Env: TEST_APP, MAX_COST_USD)
    delivery, plus behavioral-acceptance.json from the post-delivery acceptance job passing on exactly the delivered commit and tree.

  acceptance ACCEPTANCE_JSON DELIVERED_COMMIT SOURCE_SCOPE [TREE]
    The behavioral-acceptance contract: schema, commit (and tree when given), one passing probe per operator check, overall verdict pass,
    and every observation passing with the check's fixed cases and its full generated-input count.

  controls RESULTS_DIR [SOURCE_SCOPE FIXTURE_COMMIT]   (build job, before any approval)
    The acceptance gate itself: the SPEC-following fixture passes; the empty base and a defect caught only by generated inputs fail.
    With a scope, the fixture's real acceptance.mts record must also satisfy the full acceptance contract (reconciles acceptance.mts output with this verdict).

  preflight EXIT_CODE RUN_JSON LEDGER RECORDING RUNS_DIR   (build job, before any approval)
    The exact live command, credential-free with a sub-request ceiling, passes every startup prerequisite and stops at the first reservation:
    outcome=budget_exhausted with FUSION_BUDGET_EXHAUSTED at phase=planning, a refusal counted, $0 everywhere,
    an initialized ledger (regular file, one link, outside the runs directory) holding only this run at $0, and an opened exchange recording for this run with no exchanges.

Writes nothing; prints one line and exits 1 on the first failure.
"""
import json, os, pathlib, re, sys

SHA = re.compile(r"[0-9a-f]{40}")
ACCEPTANCE_SCHEMA = "fusion-m1-behavioral-acceptance-v1"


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


def criteria_of(scope):
    checks = scope.get("checks") if isinstance(scope, dict) else None
    need(isinstance(checks, list) and checks and all(isinstance(c, dict) for c in checks), "source scope has no operator behavioral checks")
    return checks


def delivery(ev_dir, env):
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
    state = load(run_files[-1], run_files[-1].name)
    need(isinstance(state, dict) and state.get("runId") == run_id and state.get("outcome") == "success" and state.get("commit") == commit,
         f"{run_files[-1].name} disagrees with the receipt (runId={state.get('runId') if isinstance(state, dict) else None} outcome={state.get('outcome') if isinstance(state, dict) else None} commit={state.get('commit') if isinstance(state, dict) else None})")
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
    calls = executed(ev, state, receipt.get("ledger"), run_id, committed)
    tree = completed(ev, state)
    behavioral_evidence(state, load(ev / "source-scope.json", "source scope"))
    delivered(ev, state, pr, commit, tree)
    return {"runId": run_id, "commit": commit, "tree": tree, "url": url, "calls": calls, "committed": committed, "ceiling": ceiling}


def live(ev_dir, env):
    d = delivery(ev_dir, env)
    ev = pathlib.Path(ev_dir)
    probes = accepted(ev, d["commit"], d["tree"])
    return (f"success: run {d['runId']} executed {d['calls']} model call(s), delivered {d['commit'][:12]} (tree {d['tree'][:12]}) as draft {d['url']}, "
            f"behavioral acceptance passed {probes} probe(s); committed ${d['committed']:.6f} of ${d['ceiling']:g}")


# FNXC:M1LiveRun 2026-12-23-03:01:
# Claude-5 outcome audit (gchalono/Fusion#110). The receipt and PR checks alone accept a run whose state says success without proving execution, a completed in-scope candidate,
# behavioral verification bound to the approved tree, or delivery of exactly that tree. Each helper closes one of those paths, from the full RunState (`fn run --json` / state.json), never the `fn run status` summary.
def executed(ev, state, ledger, run_id, committed):
    usage = state.get("usage")
    need(isinstance(usage, dict) and usage, "run state has no usage record: no evidence the assignment executed")
    calls = sum(u.get("modelCalls", 0) for u in usage.values() if isinstance(u, dict) and isinstance(u.get("modelCalls", 0), int))
    need(calls >= 1, f"run state records {calls} model calls: no evidence the assignment executed")
    rec = load(ev / "exchanges.json", "exchange recording")
    need(isinstance(rec, dict) and rec.get("schema") == "fusion-recorded-chat-v1" and rec.get("runId") == run_id,
         f"exchange recording is not this run's (schema={rec.get('schema') if isinstance(rec, dict) else None} runId={rec.get('runId') if isinstance(rec, dict) else None})")
    need(isinstance(rec.get("exchanges"), list) and rec["exchanges"], "exchange recording holds no exchanges: no evidence a model request was answered")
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
    observed = {o.get("criterion") for o in evidence.get("observations") or [] if isinstance(o, dict)}
    missing = [c.get("criterion") for c in criteria_of(scope) if c.get("criterion") not in observed]
    need(not missing, f"controller behavioral evidence has no observation for: {missing}")
    return tree


def behavioral_evidence(state, scope):
    obs = (state.get("behaviorEvidence") or {}).get("observations")
    need(isinstance(obs, list) and obs, "behavioral evidence has no observations")
    bad = [o for o in obs if not isinstance(o, dict) or o.get("actual") != o.get("expected")]
    need(not bad, f"{len(bad)} behavioral observation(s) did not match")
    # observeBehavior records one observation per fixed case (procedure = entry) and one per generated or replayed input (procedure = "property:" + entry); actual/expected are digests.
    for c in criteria_of(scope):
        mine = [o for o in obs if o.get("criterion") == c.get("criterion")]
        cases = sum(1 for o in mine if not str(o.get("procedure", "")).startswith("property:"))
        generated = len(mine) - cases
        label = str(c.get("criterion"))[:60]
        need(cases == len(c.get("cases") or []), f"behavioral evidence has {cases} fixed-case observation(s) for {label!r}, expected {len(c.get('cases') or [])}")
        need(generated >= (c.get("property") or {}).get("count", 1), f"behavioral evidence has {generated} generated observation(s) for {label!r}")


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


def accepted(ev, commit, tree):
    # Written by the m1-acceptance job (checks/acceptance.mts) against the delivered PR head; the engine's own evidence above is not a substitute.
    return acceptance(ev / "behavioral-acceptance.json", commit, ev / "source-scope.json", tree, count_only=True)


def acceptance(path, commit, scope_path, tree=None, count_only=False):
    acc = load(path, "behavioral-acceptance.json (candidate-bound behavioral verification of the delivered commit)")
    need(isinstance(acc, dict) and acc.get("schema") == ACCEPTANCE_SCHEMA, f"behavioral acceptance schema is {acc.get('schema') if isinstance(acc, dict) else None}")
    need(isinstance(commit, str) and SHA.fullmatch(commit) and acc.get("commit") == commit and (tree is None or acc.get("tree") == tree),
         f"behavioral acceptance verified {acc.get('commit')} (tree {acc.get('tree')}), not the delivered {commit} (tree {tree})")
    probes = acc.get("probes")
    need(isinstance(probes, list) and probes, "behavioral acceptance ran no probes")
    bad = [(p.get("id"), p.get("verdict")) if isinstance(p, dict) else (None, p) for p in probes if not (isinstance(p, dict) and p.get("verdict") == "pass")]
    need(not bad, f"behavioral acceptance probes did not all pass: {bad}")
    need(acc.get("verdict") == "pass", f"behavioral acceptance verdict is {acc.get('verdict')}")
    obs = acc.get("observations")
    need(isinstance(obs, list) and obs and all(isinstance(o, dict) and o.get("ok") is True and o.get("actual") == o.get("expected") for o in obs),
         "behavioral acceptance has failed, missing or inconsistent observations")
    checks = criteria_of(load(scope_path, "source scope"))
    need(len(probes) == len(checks), f"behavioral acceptance has {len(probes)} probe(s) for {len(checks)} operator check(s)")
    for k, c in enumerate(checks, 1):
        need(any(isinstance(p, dict) and p.get("criterion") == c.get("criterion") for p in probes), f"check {k}: no probe for its criterion")
        mine = [o for o in obs if o.get("check") == k and o.get("criterion") == c.get("criterion")]
        cases = sum(1 for o in mine if o.get("kind") == "case")
        generated = sum(1 for o in mine if o.get("kind") == "generated")
        need(cases == len(c.get("cases") or []), f"check {k}: {cases} fixed-case observation(s), expected {len(c.get('cases') or [])}")
        need(generated == (c.get("property") or {}).get("count"), f"check {k}: {generated} generated observation(s), expected {(c.get('property') or {}).get('count')}")
    if count_only:
        return len(probes)
    return f"acceptance: {len(obs)} sandboxed observations, {len(probes)} probe(s) passed on {commit[:12]} (supervised operator checks, not independent acceptance)"


def controls(results_dir, scope_path=None, commit=None):
    d = pathlib.Path(results_dir)
    for name, want in {"spec-fixture": 0, "empty-base": 1, "table-404": 1}.items():
        f = d / f"{name}.exit"
        need(f.is_file(), f"control {name} did not run")
        rc = int(f.read_text().strip() or "-1")
        need(rc == want, f"control {name} exited {rc}, expected {want}")
        acc = load(d / f"{name}.json", f"control {name} record")
        need(acc.get("schema") == ACCEPTANCE_SCHEMA and acc.get("verdict") == ("pass" if want == 0 else "fail"), f"control {name} record verdict={acc.get('verdict')}")
    gen_fail = [o for o in load(d / "table-404.json", "control table-404 record").get("observations", []) if not o.get("ok")]
    need(gen_fail and all(o.get("kind") == "generated" for o in gen_fail), "table-404 control was not caught by generated inputs only")
    if scope_path is not None:
        # The record acceptance.mts actually wrote for the passing fixture must satisfy the same contract the live verdict applies to the delivered head.
        acceptance(d / "spec-fixture.json", commit, scope_path)
        return "controls: SPEC-following fixture passes the full acceptance contract; empty base and generated-input-only defect fail"
    return "controls: SPEC-following fixture passes; empty base and generated-input-only defect fail"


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


USAGE = ("usage: m1-verdict.py delivery EV_DIR | live EV_DIR | acceptance ACCEPTANCE_JSON COMMIT SCOPE [TREE] | controls DIR [SCOPE COMMIT]"
         " | preflight EXIT_CODE RUN_JSON LEDGER RECORDING RUNS_DIR")


def main(argv, env):
    try:
        if argv[:1] == ["delivery"] and len(argv) == 2:
            d = delivery(argv[1], env)
            msg = f"delivery: run {d['runId']} executed {d['calls']} model call(s) and delivered {d['commit'][:12]} (tree {d['tree'][:12]}) as draft {d['url']}; behavioral acceptance pending"
        elif argv[:1] == ["live"] and len(argv) == 2:
            msg = live(argv[1], env)
        elif argv[:1] == ["preflight"] and len(argv) == 6:
            msg = preflight(*argv[1:])
        elif argv[:1] == ["acceptance"] and len(argv) in (4, 5):
            msg = acceptance(*argv[1:])
        elif argv[:1] == ["controls"] and len(argv) in (2, 4):
            msg = controls(*argv[1:])
        else:
            print(USAGE, file=sys.stderr)
            return 2
    except Refused as e:
        print(f"::error::M1 {argv[0]} verdict: FAILED: {e}")
        return 1
    print(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
