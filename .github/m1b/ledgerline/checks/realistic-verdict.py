"""
FNXC:M1LiveRun 2026-12-23-03:01:
Operator directive: before requesting approval, demonstrate successful verdict classification on realistic engine-generated state and delivery evidence,
and its rejection of incomplete execution, failed acceptance and missing delivery.

Input is a real run of the candidate engine: the offline e2e `happy` scenario (packages/engine/src/autonomous-run/__tests__/fixtures/e2e-driver.ts), which runs the real controller,
real Pi sessions and tool loop, real verification, real behavioral evidence, approval and delivery commit, and a real git push to a local bare remote; only the model is scripted.
The evidence directory is assembled the way the m1-run job assembles it: the runs directory is copied and the receipt is written by the workflow's own Collect receipts code (extracted verbatim from the workflow file).

Engine-generated (used as is): runs/<id>/state.json and run-1.json (the full RunState: outcome, phase, commit, usage, budget, filesChanged, approval, scopeDigest, behaviorEvidence, workspace),
the delivered commit's sha, tree and parents (read from the pushed remote), and the operator scope (rebuilt by e2e-scope.mts and checked against the run's scopeDigest).
Synthesized, because the offline harness has no CLI process, GitHub, shared ledger or recording (each listed in the output): fn-exit-code, the pull request URL in state and pull-request.json,
ledger.json (from the run's own budget), exchanges.json (one entry per model request the run made) and behavioral-acceptance.json (the passing contract shape; the real acceptance.mts output is judged by the controls step).

Usage: python3 -I realistic-verdict.py E2E_SCRATCH E2E_STDOUT SCOPE_JSON PREFLIGHT_RUN_JSON PREFLIGHT_EXIT_CODE WORKFLOW OUT_DIR   (Env: TEST_APP, MAX_COST_USD)
Exit 0 only if the realistic evidence passes `delivery` and `live` and every negative control is refused.
"""
import copy, importlib.util, json, os, pathlib, shutil, subprocess, sys

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("m1_verdict", HERE.parent / "m1-verdict.py")
verdict = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verdict)


def receipt_code(workflow):
    """The Collect receipts step's run-directory copy, run selection and receipt writer, verbatim from the workflow."""
    text = pathlib.Path(workflow).read_text()
    body = text[text.index("      - name: Collect receipts"):text.index("      - name: Refuse to publish evidence")]
    lines = [l[10:] if l.startswith(" " * 10) else l.strip() for l in body.splitlines()]
    copy_lines = [l for l in lines if l.startswith(('mkdir -p "$EV/runs"', 'tar -C "$RUNS"'))]
    select = [l for l in lines if l.startswith(("mapfile -t ids", 'id=""'))]
    start = next(i for i, l in enumerate(lines) if l.startswith("python3 -I - \"$EV\" \"$id\" <<'PY'"))
    end = next(i for i in range(start + 1, len(lines)) if lines[i] == "PY")
    assert len(copy_lines) == 2 and len(select) == 2, (copy_lines, select)
    return "\n".join(copy_lines + select), "\n".join(lines[start + 1:end]) + "\n"


def git(remote, *args):
    return subprocess.run(["git", "-C", str(remote), *args], capture_output=True, text=True, check=True).stdout.strip()


def collect(workflow, runs, ev, env):
    shell, py = receipt_code(workflow)
    run_env = {"PATH": "/usr/bin:/bin", "RUNS": str(runs), "EV": str(ev)}
    run_id = subprocess.run(["bash", "-c", "set -uo pipefail\n" + shell + '\nprintf "%s" "$id"\n'], env=run_env, capture_output=True, text=True).stdout
    run_env.update(RUN_URL="offline-e2e", IN_SHA="-", IN_TREE="-", TGZ_SHA256="-", M1_SPEC_SHA256="-", M1_EXECUTION_PAYLOAD_SHA256="-", M1_SOURCE_SCOPE_SHA256="-",
                   M1_EFFECTIVE_SCOPE_SHA256="-", TEST_APP=env["TEST_APP"], TEST_APP_BASE="-", MODEL="offline", PRICE_INPUT="-", PRICE_CACHED="-", PRICE_OUTPUT="-", MAX_COST_USD=env["MAX_COST_USD"])
    subprocess.run([sys.executable, "-I", "-c", py, str(ev), run_id], env=run_env, capture_output=True, text=True, check=True)
    return run_id


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj, indent=2, sort_keys=True) + "\n")


def acceptance_record(commit, tree, scope):
    obs, probes = [], []
    for k, c in enumerate(scope["checks"], 1):
        mine = [{"check": k, "criterion": c["criterion"], "kind": "case", "argv": t["argv"], "expected": t["expected"], "actual": t["expected"], "exitCode": 0, "timedOut": False, "ok": True} for t in c["cases"]]
        mine += [{"check": k, "criterion": c["criterion"], "kind": "generated", "argv": [str(i)], "expected": "x", "actual": "x", "exitCode": 0, "timedOut": False, "ok": True} for i in range(c["property"]["count"])]
        obs += mine
        probes.append({"id": f"check-{k}", "criterion": c["criterion"], "observations": len(mine), "failed": 0, "verdict": "pass"})
    return {"schema": verdict.ACCEPTANCE_SCHEMA, "kind": "SYNTHESIZED for the offline realistic-verdict check", "commit": commit, "tree": tree, "verdict": "pass", "probes": probes, "observations": obs}


def main(argv, env):
    scratch, stdout, scope_path, pre_run, pre_rc, workflow, out = argv
    scratch, out = pathlib.Path(scratch), pathlib.Path(out)
    remote = scratch / "remote.git"
    result = next(json.loads(l[len("E2E_RESULT "):]) for l in pathlib.Path(stdout).read_text().splitlines() if l.startswith("E2E_RESULT "))
    printed = result["state"]
    run_id = printed["runId"]
    state = json.loads((scratch / "runs" / run_id / "state.json").read_text())
    if state.get("outcome") != "success" or state.get("phase") != "done" or not state.get("commit"):
        print(f"::error::offline e2e happy run did not deliver: outcome={state.get('outcome')} phase={state.get('phase')} reason={str(state.get('failureReason'))[:400]}")
        return 1
    commit, ws = state["commit"], state["workspace"]
    branch_head = git(remote, "rev-parse", f"refs/heads/{ws['branch']}")
    if branch_head != commit:
        print(f"::error::pushed branch {ws['branch']} is at {branch_head}, not the run's commit {commit}")
        return 1
    tree = git(remote, "rev-parse", f"{commit}^{{tree}}")
    parents = git(remote, "rev-list", "--parents", "-n", "1", commit).split()[1:]
    scope = json.loads(pathlib.Path(scope_path).read_text())
    pr_url = f"https://github.com/{env['TEST_APP']}/pull/1"
    synthesized = ["fn-exit-code (the driver is not the fn CLI process)", "prUrl in state.json/run-1.json and pull-request.json (no GitHub offline)",
                   "ledger.json (from the run's own budget; the scenario uses no shared ledger)", "exchanges.json (one entry per model request; no recording offline)",
                   "behavioral-acceptance.json (passing contract shape; real acceptance.mts output is judged in the controls step)"]

    if out.exists():
        shutil.rmtree(out)
    work = out.parent / (out.name + "-work")
    if work.exists():
        shutil.rmtree(work)

    def build(name, mutate_state=None, rc="0", runs_from=None):
        runs, ev = work / name / "runs", out / name
        shutil.copytree(runs_from or (scratch / "runs"), runs, symlinks=True)
        st = json.loads((runs / run_id / "state.json").read_text()) if not runs_from else None
        if st is not None:
            st["prUrl"] = pr_url
            if mutate_state:
                mutate_state(st)
            write(runs / run_id / "state.json", st)
        ev.mkdir(parents=True)
        write(ev / "fn-exit-code", rc + "\n")
        doc = st or json.loads(next((runs).glob("*/state.json")).read_text())
        b = doc.get("budget") or {}
        write(ev / "ledger.json", {"runs": {doc["runId"]: {"committedUsd": b.get("committedUsd"), "pendingUsd": b.get("pendingUsd")}}})
        rid = collect(workflow, runs, ev, env)
        write(ev / "run-1.json", doc)
        calls = sum((u or {}).get("modelCalls", 0) for u in (doc.get("usage") or {}).values())
        write(ev / "exchanges.json", {"schema": "fusion-recorded-chat-v1", "runId": doc["runId"], "synthesized": True, "exchanges": [{"synthesized": True}] * calls, "failures": []})
        write(ev / "source-scope.json", scope)
        write(ev / "effective-source-scope.json", scope)
        write(ev / "delivered-commit.json", {"sha": commit, "tree": tree, "parents": parents})
        write(ev / "pull-request.json", {"url": pr_url, "draft": True, "state": "open", "head": commit, "headRef": ws["branch"], "headRepo": env["TEST_APP"], "base": "main", "baseSha": ws["baseCommit"], "createdAt": "synthesized"})
        write(ev / "behavioral-acceptance.json", acceptance_record(commit, tree, scope))
        return ev, rid

    def judge(mode, ev):
        try:
            r = getattr(verdict, mode)(str(ev), env)
            return True, r if isinstance(r, str) else f"delivery ok: {r['commit'][:12]}"
        except verdict.Refused as e:
            return False, str(e)

    report = {"engineRun": run_id, "commit": commit, "tree": tree, "parents": parents, "branch": ws["branch"], "synthesized": synthesized, "positive": {}, "negative": {}}
    ok = True
    ev, rid = build("realistic")
    challenge_in_source = (scratch / "runs" / ".behavior-challenges").exists()
    leaked = [str(p) for p in ev.rglob("*") if ".behavior-challenges" in p.parts]
    report["challengeStore"] = {"presentInEngineRunsDir": challenge_in_source, "copiedIntoEvidence": leaked}
    if rid != run_id or leaked:
        print(f"::error::receipt code selected {rid!r} (expected {run_id}) or copied challenge material: {leaked}")
        ok = False
    for mode in ("delivery", "live"):
        passed, msg = judge(mode, ev)
        report["positive"][mode] = msg
        print(f"realistic {mode}: {'PASS' if passed else 'FAILED'}: {msg}")
        ok &= passed

    negatives = {}

    def control(name, mode, **kw):
        prep = kw.pop("prep", None)
        e, _ = build(name, **kw)
        if prep:
            prep(e)
        negatives[name] = (mode, e)

    def drop(*files):
        return lambda e: [os.remove(e / f) for f in files]

    def edit(file, fn):
        def go(e):
            d = json.loads((e / file).read_text()); fn(d); write(e / file, d)
        return go

    # Incomplete or unsuccessful execution, through the real receipt code.
    control("incomplete-outcome", "delivery", mutate_state=lambda s: s.update(outcome="stalled", phase="reviewing"))
    control("no-delivered-commit", "delivery", mutate_state=lambda s: s.update(commit=None))
    control("no-model-calls", "delivery", mutate_state=lambda s: [u.update(modelCalls=0) for u in s["usage"].values()])
    control("unapproved", "delivery", mutate_state=lambda s: s.pop("approval"))
    control("behavior-evidence-other-tree", "delivery", mutate_state=lambda s: s["behaviorEvidence"].update(tree=parents[0] if parents else "0" * 40))
    control("fn-exit-nonzero", "delivery", rc="1")
    # Real engine startup-refusal state: the exact live command's credential-free preflight (budget_exhausted at planning, $0).
    pre_runs = work / "preflight-src"
    pre_state = json.loads(pathlib.Path(pre_run).read_text())
    write(pre_runs / pre_state["runId"] / "state.json", pre_state)
    control("preflight-refusal-state", "delivery", rc=pathlib.Path(pre_rc).read_text().strip() if pathlib.Path(pre_rc).is_file() else str(pre_rc), runs_from=pre_runs)
    # The same state must be refused on its content alone, even if the exit code were lost or zero.
    control("preflight-refusal-state-exit-0", "delivery", rc="0", runs_from=pre_runs)
    # Failed or missing behavioral acceptance.
    control("acceptance-missing", "live", prep=drop("behavioral-acceptance.json"))
    control("acceptance-failed-probe", "live", prep=edit("behavioral-acceptance.json", lambda d: d["probes"][0].update(verdict="fail")))
    control("acceptance-failed-observation", "live", prep=edit("behavioral-acceptance.json", lambda d: d["observations"][-1].update(ok=False, actual="other")))
    control("acceptance-other-commit", "live", prep=edit("behavioral-acceptance.json", lambda d: d.update(commit=parents[0] if parents else "0" * 40)))
    # Missing or wrong delivery.
    control("pull-request-missing", "delivery", prep=drop("pull-request.json"))
    control("pull-request-not-draft", "delivery", prep=edit("pull-request.json", lambda d: d.update(draft=False)))
    control("delivered-commit-missing", "delivery", prep=drop("delivered-commit.json"))
    control("delivered-tree-is-base-tree", "delivery", prep=edit("delivered-commit.json", lambda d: d.update(tree=git(remote, "rev-parse", f"{parents[0]}^{{tree}}") if parents else "0" * 40)))
    control("receipt-missing", "delivery", prep=drop("m1-receipt.json"))

    for name, (mode, e) in negatives.items():
        modes = (mode, "live") if mode == "delivery" else (mode,)
        for m in modes:
            passed, msg = judge(m, e)
            report["negative"][f"{name}/{m}"] = msg
            print(f"negative control {name} ({m}): {'REFUSED' if not passed else 'WRONGLY PASSED'}: {msg}")
            ok &= not passed
    shutil.rmtree(work)
    write(out / "realistic-verdict.json", report)
    print(f"realistic verdict: {'every check held' if ok else 'FAILED'} ({len(report['negative'])} negative controls)")
    return 0 if ok else 1


if __name__ == "__main__":
    if len(sys.argv) != 8:
        print(__doc__.strip().splitlines()[-2], file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1:], os.environ))
