"""Paired offline Luna wire-protocol rehearsal, strictly no real provider transport.

FNXC:AdaptiveRuntime 2026-12-20-08:26:
Rehearse the original fifty-task cohort with the same source and case hash in
both arms. A fake upstream returns authored repairs, not model predictions.
Exercise real reservation-before-transport and edit validation; no live
authority, no provider key, no HTTP client, no test execution in this CLI.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from adaptive_policy import choose
from architecture_controller import replace_all
from benchmark_suite import public_tests
from benchmark_tasks import cases
from benchmark_v2 import CATALOG, NEW_TASKS
from context_engine import RepositoryContext
from luna_adaptive_protocol import encode, decode, MODEL, INPUT_BOUND, MAX_OUTPUT
from repository_agent import Snapshot, canonical, digest, fingerprint, private_new, Refused
from surgical_edits import apply_edits

sys.path.insert(0, str(Path(__file__).resolve().parent.parent/"planning-collector"))
from gateway import Artifacts, Gateway, Policy

TASKS = tuple(CATALOG[s.id] for s in NEW_TASKS)
ARMS = ("standalone", "adaptive")
CLASSIFICATION = "OFFLINE_MATCHED_WIRE_REHEARSAL_AUTHORED_RESPONSES_NOT_MODEL_PERFORMANCE"
DESTINATION = "https://offline.invalid/v1/chat/completions"


def snapshot(spec):
    files={p:v.encode() for p,v in spec.baseline.items()}
    files["tests/test_public.py"]=public_tests(spec).encode()
    return Snapshot("0"*40,files,tuple(sorted(files)),frozenset(spec.baseline))


def control_reply(spec, raw):
    req=json.loads(raw)
    ctx=json.loads(req["messages"][1]["content"])
    if ctx["objective"]!=spec.objective:
        raise Refused("scripted_objective_mismatch")
    name=req["tools"][0]["function"]["name"]
    edits=[]
    for path, fixed in sorted(spec.repaired.items()):
        current=ctx["context"]["files"].get(path)
        if current is None or current==fixed:
            continue
        if name=="replace_files":
            edits.append({"path":path,"content":fixed})
        elif name=="edit_exact":
            edits.append({"path":path,"old":current,"new":fixed})
        else:
            raise Refused("scripted_tool_mismatch")
    return canonical({"model":MODEL,"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2},
        "choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":None,
            "tool_calls":[{"type":"function","function":{"name":name,"arguments":canonical({"edits":edits}).decode()}}]}}]})


def dispatch_control(spec, raw, root):
    """Actual gateway + exclusively in-process authored transport."""
    root.mkdir(mode=0o700)
    private_new(root/".offline-test",b"")
    policy=Policy("offline-test",MODEL,DESTINATION,("offline.invalid",),1,
                  INPUT_BOUND+MAX_OUTPUT,1_000_000,1_000_000,INPUT_BOUND,MAX_OUTPUT,MAX_OUTPUT)
    calls=[]
    def transport(url, payload):
        if url!=DESTINATION or payload!=raw or calls:
            raise Refused("offline_transport_mismatch")
        receipt=json.loads((root/"reservation-0001.json").read_bytes())
        if receipt["request_sha256"]!=digest(raw):
            raise Refused("reservation_mismatch")
        calls.append(1)
        return 200,"application/json",control_reply(spec,payload)
    gateway=Gateway(policy,Artifacts(root,offline=True),transport)
    status,kind,response=gateway.handle(raw)
    if status!=200 or kind!="application/json" or len(calls)!=1 or gateway.budget.calls!=1:
        raise Refused("offline_gateway_refused")
    return decode(response,raw), {"wire_bytes":len(raw),"response_bytes":len(response),
                                  "mock_dispatches":len(calls),"reservations":gateway.budget.calls}


def run(output, seed):
    rows=[]
    output=Path(output).absolute()
    if output.is_relative_to(Path(__file__).resolve().parents[2]):
        raise Refused("output_must_be_outside_source")
    output.mkdir(mode=0o700)
    with TemporaryDirectory(prefix="fusion-luna-wire-") as tmp:
        for spec in TASKS:
            snap=snapshot(spec)
            case_hash=digest(canonical(cases(spec,int.from_bytes(hashlib.sha256(
                canonical([seed,spec.id])).digest()[:16],"big"))))
            for arm in ARMS:
                if arm=="adaptive":
                    route=choose(snap,snap.files,RepositoryContext(snap),spec.objective,8192)
                    ctx,fmt=route.context,route.edit_format
                else:
                    ctx={"files":{p:v.decode() for p,v in snap.files.items()},"map":{}}
                    fmt="replace_files"
                # No fabricated passing baseline or case observations: this is
                # a codec/patch rehearsal, not the architecture test loop.
                req={"objective":spec.objective,"arm":arm,"context":ctx,
                     "editable":sorted(snap.editable),"feedback":{"classification":"wire_rehearsal_no_tests"},
                     "remaining_requests":1}
                if arm=="adaptive":
                    req["edit_format"]=fmt
                raw=encode(req)
                reply, measured=dispatch_control(spec,raw,Path(tmp)/(spec.id+"-"+arm))
                patched=apply_edits(snap,snap.files,reply["edits"]) if fmt=="surgical" else replace_all(
                    snap,snap.files,reply["edits"],8)
                expected={**snap.files,**{p:v.encode() for p,v in spec.repaired.items()}}
                if patched!=expected:
                    raise Refused("authored_repair_mismatch")
                rows.append({"task":spec.id,"arm":arm,"edit_format":fmt,"baseline":fingerprint(snap.files),
                    "case_hash":case_hash,"candidate":fingerprint(patched),**measured})
    summary={"classification":CLASSIFICATION,"tasks":len(TASKS),"pairs":len(rows)//2,
             "paid_provider_requests":0,"tests_executed":0,
             "arms":{arm:{"wire_bytes":sum(r["wire_bytes"] for r in rows if r["arm"]==arm),
                          "mock_dispatches":sum(r["mock_dispatches"] for r in rows if r["arm"]==arm),
                          "reservations":sum(r["reservations"] for r in rows if r["arm"]==arm),
                          "identical_authored_patch":sum(r["arm"]==arm for r in rows)} for arm in ARMS}}
    private_new(output/"summary.json",canonical({**summary,"rows":rows}))
    return summary


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--seed",required=True,type=int)
    args=parser.parse_args()
    print(json.dumps(run(args.output,args.seed),sort_keys=True))
