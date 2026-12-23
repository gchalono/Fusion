"""Matched 50-task context benchmark preparation and isolated scripted pilot.

FNXC:MatchedContext 2026-12-20-19:24:
The original fifty small tasks produce identical wire payloads in both arms.
Keep half unchanged and add deterministic unrelated read-only modules to the
other half, preserving the objective/public/held-out cases. Compare within
each stratum, equal per-task caps, alternate arm order. No live transport.
"""
import argparse
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import tempfile

from adaptive_gateway_rehearsal import TASKS, dispatch_control, snapshot
from adaptive_policy import choose
from architecture_controller import Limits, ScriptedRuntime, replace_all, run as controller_run
from benchmark_suite import compare
from benchmark_tasks import cases
from context_engine import RepositoryContext
from luna_adaptive_protocol import encode, INPUT_BOUND, MAX_OUTPUT
from repository_agent import Snapshot, canonical, digest, fingerprint, private_new, Refused, git, materialize, capture
from sandbox import run_tests_feedback, run_benchmark_probe
from surgical_edits import apply_edits

ARMS=("standalone","adaptive")
CONTEXT_CAP=8192
EXTRA_PER_ARM=4
# Historical doubled reservation rates only; not a fresh price quote.
INPUT_RATE=200000
OUTPUT_RATE=1000000
WORST=(INPUT_BOUND*INPUT_RATE+MAX_OUTPUT*OUTPUT_RATE+999999)//1000000
CLASSIFICATION="OFFLINE_MATCHED_CONTEXT_STRESS_AUTHORED_NOT_MODEL_PERFORMANCE"


def cohort():
    for n,spec in enumerate(TASKS):
        original=snapshot(spec)
        if n%2==0:
            yield spec,original,"small"
            continue
        # Increase source bytes, not task complexity or editable authority.
        # A deterministic comment pad in the primary source is identical in
        # baseline and authored repair; unrelated module content is read-only.
        bad=dict(spec.baseline)
        good=dict(spec.repaired)
        path=sorted(original.editable)[0]
        pad="\n" + "# Preserve existing compatibility and stable public interface.\n"*20
        bad[path]+=pad;good[path]+=pad
        i=0
        while True:
            variant=replace(spec,baseline=bad,repaired=good)
            snap=snapshot(variant)
            full=len(canonical({"files":{p:v.decode() for p,v in snap.files.items()},"map":{}}))
            if full>=6300:
                if full>CONTEXT_CAP:
                    raise Refused("expanded_fixture_overflow")
                break
            name=f"extras/reference_{i:02d}.py"
            text=f"def utility_{i:02d}(value):\n    return value\n"+"# unrelated reference module.\n"*12
            bad[name]=good[name]=text
            i+=1
        # Freeze exact original write scope; distractors remain read-only.
        snap=Snapshot(snap.commit,snap.files,snap.paths,original.editable)
        yield variant,snap,"expanded"


def seed_for(seed,task):
    return int.from_bytes(hashlib.sha256(canonical([seed,task])).digest()[:16],"big")


def request(spec,snap,arm):
    if arm=="adaptive":
        route=choose(snap,snap.files,RepositoryContext(snap),spec.objective,CONTEXT_CAP)
        ctx,fmt,mode=route.context,route.edit_format,route.mode
    else:
        ctx={"files":{p:v.decode() for p,v in snap.files.items()},"map":{}}
        fmt,mode="replace_files","full"
    if len(canonical(ctx))>CONTEXT_CAP: raise Refused("context_cap")
    req={"objective":spec.objective,"arm":arm,"context":ctx,"editable":sorted(snap.editable),
         "feedback":{"classification":"wire_rehearsal_no_tests"},"remaining_requests":1}
    if arm=="adaptive": req["edit_format"]=fmt
    return req,fmt,mode


def freeze_plan(seed):
    """Public plan metadata only; keep actual seed and case vectors private."""
    trials=[]
    for i,(spec,snap,stratum) in enumerate(cohort()):
        ordered=ARMS if i%2==0 else ARMS[::-1]
        manifest={"task":spec.id,"stratum":stratum,"baseline":fingerprint(snap.files),
                  "objective":digest(spec.objective.encode()),
                  "case_hash":digest(canonical(cases(spec,seed_for(seed,spec.id)))),
                  "editable":sorted(snap.editable)}
        for arm in ordered:
            req,fmt,mode=request(spec,snap,arm)
            trials.append({**manifest,"arm":arm,"route":mode,"format":fmt,
                           "initial_wire_sha256":digest(encode(req)),"initial_wire_bytes":len(encode(req))})
    max_calls=len(trials)+2*EXTRA_PER_ARM
    return {"classification":"UNSIGNED_COMPARISON_PREPARATION_NO_LIVE_AUTHORITY",
            "trials":trials,"max_requests":max_calls,"per_arm_extra":EXTRA_PER_ARM,
            "max_context_bytes":CONTEXT_CAP,"historical_rate_estimate_micro_usd":max_calls*WORST,
            "provider_hard_cap_confirmed":False,"paid_requests":0}


def run_wire(output,seed):
    output=Path(output).absolute()
    if output.is_relative_to(Path(__file__).resolve().parents[2]):
        raise Refused("output_must_be_outside_source")
    output.mkdir(mode=0o700)
    plan=freeze_plan(seed)
    rows=[]
    with tempfile.TemporaryDirectory(prefix="fusion-matched-wire-") as tmp:
        for i,(spec,snap,stratum) in enumerate(cohort()):
            for arm in (ARMS if i%2==0 else ARMS[::-1]):
                req,fmt,mode=request(spec,snap,arm)
                raw=encode(req)
                reply,m=dispatch_control(spec,raw,Path(tmp)/(spec.id+"-"+arm))
                result=(apply_edits(snap,snap.files,reply["edits"]) if fmt=="surgical"
                        else replace_all(snap,snap.files,reply["edits"],8))
                expected={**snap.files,**{p:v.encode() for p,v in spec.repaired.items()}}
                if result!=expected: raise Refused("authored_candidate_mismatch")
                rows.append({"task":spec.id,"stratum":stratum,"arm":arm,
                             "route":mode,"format":fmt,"candidate":fingerprint(result),**m})
    summary={"classification":CLASSIFICATION,"pairs":len(rows)//2,
             "mock_gateway_requests":sum(r["mock_dispatches"] for r in rows),
             "paid_requests":0,"tests_executed":0,"plan_sha256":digest(canonical(plan)),"strata":{}}
    for stratum in ("small","expanded"):
        summary["strata"][stratum]={arm:{"tasks":sum(r["arm"]==arm and r["stratum"]==stratum for r in rows),
            "wire_bytes":sum(r["wire_bytes"] for r in rows if r["arm"]==arm and r["stratum"]==stratum),
            "surgical":sum(r["format"]=="surgical" for r in rows if r["arm"]==arm and r["stratum"]==stratum),
            "ranked":sum(r["route"]=="ranked" for r in rows if r["arm"]==arm and r["stratum"]==stratum)}
            for arm in ARMS}
    private_new(output/"plan.json",canonical(plan))
    private_new(output/"summary.json",canonical({**summary,"rows":rows}))
    return summary


def isolated_pilot(output,seed):
    output=Path(output).absolute()
    if output.is_relative_to(Path(__file__).resolve().parents[2]):
        raise Refused("output_must_be_outside_source")
    output.mkdir(mode=0o700)
    rows=[]
    # Two small and two expanded tasks. Actual baseline/public tests/independent
    # acceptance in the existing sandbox; responses remain authored controls.
    for i,(spec,snap,stratum) in enumerate(list(cohort())[:4]):
        with tempfile.TemporaryDirectory(prefix="fusion-matched-pilot-") as tmp:
            root=Path(tmp); repo=root/"repo"; repo.mkdir()
            materialize(snap.files,repo)
            git(repo,"init","-q","--initial-branch=wip/matched-context")
            git(repo,"add","--",*snap.paths)
            git(repo,"-c","user.name=Fusion Synthetic Fixture","-c","user.email=fixture@example.invalid",
                "commit","-qm","Matched context fixture")
            committed=capture(repo,list(snap.paths),sorted(snap.editable))
            for arm in (ARMS if i%2==0 else ARMS[::-1]):
                calls=[]
                def complete(req):
                    raw=encode(req)
                    reply,m=dispatch_control(spec,raw,root/f"wire-{arm}-{len(calls)}")
                    calls.append(m)
                    return reply
                result=controller_run(repo,committed,spec.objective,cases(spec,seed_for(seed,spec.id)),
                    output/(spec.id+"-"+arm),arm=arm,runtime=ScriptedRuntime(complete),
                    checker=run_tests_feedback,probe=run_benchmark_probe,compare=lambda v,a:compare(spec,v,a),
                    limits=Limits(requests=1,context_bytes=CONTEXT_CAP))
                rows.append({"task":spec.id,"stratum":stratum,**result,
                             "wire_bytes":sum(c["wire_bytes"] for c in calls)})
    summary={"classification":"OFFLINE_MATCHED_CONTEXT_ISOLATED_PILOT_NOT_MODEL_PERFORMANCE",
             "pairs":len(rows)//2,"trials":len(rows),
             "accepted":sum(r["state"]=="REVIEW_REQUIRED" for r in rows),
             "independent_passed":sum(r["independent_passed"] for r in rows),
             "independent_tests":sum(r["independent_tests"] for r in rows),
             "mock_requests":sum(r["requests"] for r in rows),"paid_requests":0}
    private_new(output/"summary.json",canonical({**summary,"rows":rows}))
    return summary


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--seed",required=True,type=int)
    parser.add_argument("--isolated-pilot",action="store_true")
    args=parser.parse_args()
    result=(isolated_pilot if args.isolated_pilot else run_wire)(args.output,args.seed)
    print(json.dumps(result,sort_keys=True))
    if args.isolated_pilot and result["accepted"]!=result["trials"]:
        raise SystemExit(1)
