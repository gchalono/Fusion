"""Paired multi-module synthetic issues, with independent seeded case oracles.

FNXC:MultiFileBenchmark 2026-12-20-07:39:
Freeze identical baseline and held-out inputs for each arm. Use only explicitly
authored control responses. The CLI uses the existing isolated worker boundary;
there is no live inference path or authorization in this benchmark.
"""
import argparse
import json
from pathlib import Path
import secrets
import tempfile

from architecture_controller import Limits, ScriptedRuntime, run
from benchmark_tasks import Task, cases, source
from benchmark_suite import public_tests, compare
from repository_agent import (canonical, capture, digest, git, materialize,
                              private_new, Refused)
from sandbox import run_tests_feedback, run_benchmark_probe


def issue(id, objective, bad, good, public, oracle, sample):
    main = "from policy import normalize\nfrom service import aggregate\n\ndef solve(data):\n    return aggregate([normalize(row) for row in data])\n"
    # Read-only unrelated modules make context selection meaningful. These are
    # authored synthetic filler, not imported dependencies or real code.
    distractors = {f"extras/module_{i:02}.py":f"def helper_{i:02}(value):\n    return value\n" for i in range(12)}
    baseline={"solution.py":main,"policy.py":source(bad[0]),"service.py":source(bad[1]),**distractors}
    fixed={**baseline,"policy.py":source(good[0]),"service.py":source(good[1])}
    return Task(id,objective+" Do not mutate any input.",baseline,fixed,tuple(public),oracle,sample,True)


def order_oracle(rows):
    out={}
    for sku,qty,price in rows:
        key=sku.strip().upper()
        if key and qty>0 and price>=0:
            out[key]=out.get(key,0)+qty*price
    return out


def permission_oracle(rows):
    out={}
    for user,role,active in rows:
        name=user.strip().casefold()
        if not name: continue
        accepted=active and role.strip().lower() in ("admin","editor")
        out[name]=out.get(name,False) or accepted
    return out


def events_oracle(rows):
    out={}
    for name,ts,v in rows:
        name=name.strip().lower()
        if not name: continue
        if name not in out or ts>=out[name][0]:
            out[name]=[ts,v]
    return {n:v[1] for n,v in out.items()}


def refunds_oracle(rows):
    out={}
    for customer,cents,eligible in rows:
        name=customer.strip()
        if name and cents>0 and eligible:
            out[name]=out.get(name,0)+min(cents,500)
    return out


TASKS=(
    issue("order-rollup","Normalize SKU by trimming and uppercasing; reject blank SKUs, nonpositive quantities and negative prices. Return total cents by SKU, accumulating duplicates.",
          ("def normalize(row):\n    sku,qty,price=row\n    return sku,qty*price",
           "def aggregate(rows):\n    return dict(rows)"),
          ("def normalize(row):\n    sku,qty,price=row\n    sku=sku.strip().upper()\n    return (sku,qty*price) if sku and qty>0 and price>=0 else None",
           "def aggregate(rows):\n    result={}\n    for row in rows:\n        if row is not None:\n            sku,total=row\n            result[sku]=result.get(sku,0)+total\n    return result"),
          ([[" x ",2,3],["X",1,7],["",2,9]],[["y",0,10]],[]),order_oracle,
          lambda r:[[r.choice([" a ","A","b","", " C"]),r.randint(-1,5),r.randint(-2,20)] for _ in range(r.randint(1,10))]),
    issue("permission-rollup","Normalize usernames by trimming/casefolding and ignore blanks. User can edit if any active row has role admin or editor, ignoring role whitespace and case.",
          ("def normalize(row):\n    user,role,active=row\n    return user,role=='admin'",
           "def aggregate(rows):\n    return dict(rows)"),
          ("def normalize(row):\n    user,role,active=row\n    user=user.strip().casefold()\n    return (user,active and role.strip().lower() in ('admin','editor')) if user else None",
           "def aggregate(rows):\n    result={}\n    for row in rows:\n        if row is not None:\n            name,allowed=row\n            result[name]=result.get(name,False) or allowed\n    return result"),
          ([[" A "," editor ",True],["a","reader",True]],[["u","admin",False],["","admin",True]],[]),permission_oracle,
          lambda r:[[r.choice([" A ","a","b","ß","SS",""]),r.choice([" ADMIN ","editor","reader",""]),bool(r.getrandbits(1))] for _ in range(r.randint(1,10))]),
    issue("event-rollup","Trim and lowercase event names; skip blank names; return latest payload by timestamp (larger wins, later occurrence wins ties).",
          ("def normalize(row):\n    name,ts,value=row\n    return name,ts,value",
           "def aggregate(rows):\n    return {name:value for name,ts,value in rows}"),
          ("def normalize(row):\n    name,ts,value=row\n    name=name.strip().lower()\n    return (name,ts,value) if name else None",
           "def aggregate(rows):\n    result={}\n    for row in rows:\n        if row is not None:\n            name,ts,value=row\n            if name not in result or ts>=result[name][0]:\n                result[name]=(ts,value)\n    return {name:item[1] for name,item in result.items()}"),
          ([[" A ",4,"x"],["a",2,"y"],["a",4,"z"]],[["",0,"discard"]],[]),events_oracle,
          lambda r:[[r.choice([" Z ","z","a","b",""]),r.randint(-3,5),r.randint(-20,20)] for _ in range(r.randint(1,10))]),
    issue("refund-rollup","Trim customer names; discard blank names, ineligible requests and nonpositive cents. Cap each individual eligible refund at 500 cents and sum by case-sensitive customer.",
          ("def normalize(row):\n    name,cents,eligible=row\n    return name,cents",
           "def aggregate(rows):\n    return dict(rows)"),
          ("def normalize(row):\n    name,cents,eligible=row\n    name=name.strip()\n    return (name,min(cents,500)) if name and eligible and cents>0 else None",
           "def aggregate(rows):\n    result={}\n    for row in rows:\n        if row is not None:\n            name,cents=row\n            result[name]=result.get(name,0)+cents\n    return result"),
          ([[" x ",600,True],["x",30,True],["x",100,False]],[["",200,True],["y",-1,True]],[]),refunds_oracle,
          lambda r:[[r.choice([" x ","x","X","y",""]),r.randint(-20,900),bool(r.getrandbits(1))] for _ in range(r.randint(1,10))]),
)


def fixture(spec, path):
    path.mkdir()
    files={p:text.encode() for p,text in spec.baseline.items()}
    files["tests/test_public.py"]=public_tests(spec).encode()
    materialize(files,path)
    git(path,"init","-q","--initial-branch=wip/multifile")
    git(path,"add","--",*files)
    git(path,"-c","user.name=Fusion Synthetic Fixture","-c","user.email=fixture@example.invalid","commit","-qm","Synthetic baseline")
    return capture(path,sorted(files),["policy.py","service.py"])


def scripted(spec, arm, *, partial=False):
    def handler(request):
        edits=[]
        paths=["policy.py"] if partial and request["remaining_requests"]==3 else ["policy.py","service.py"]
        for p in paths:
            original=request["context"]["files"][p]
            fixed=spec.repaired[p]
            if original==fixed: continue
            if arm=="standalone" or (arm=="adaptive" and request.get("edit_format")=="replace_files"):
                edits.append({"path":p,"content":fixed})
            else:
                # Replace the function body, not the signature or other code.
                old=original.split("\n",1)[1]
                new=fixed.split("\n",1)[1]
                edits.append({"path":p,"sha256":digest(original.encode()),"old":old,"new":new})
        return {"finish":"complete","edits":edits}
    return ScriptedRuntime(handler)


def benchmark(output, *, seed, checker=run_tests_feedback, probe=run_benchmark_probe, limits=Limits(), adaptive=False):
    output=Path(output).absolute()
    if output.is_relative_to(Path(__file__).resolve().parents[2]):
        raise Refused("output_must_be_outside_source")
    output.mkdir(mode=0o700)
    results=[]
    arms=("standalone","fusion","adaptive") if adaptive else ("standalone","fusion")
    for i,spec in enumerate(TASKS):
        vectors=cases(spec,seed+i)
        with tempfile.TemporaryDirectory(prefix="fusion-multifile-") as tmp:
            repo=Path(tmp)/"repo"
            snapshot=fixture(spec,repo)
            for arm in arms:
                result=run(repo,snapshot,spec.objective,vectors,output/f"{spec.id}-{arm}",
                           arm=arm,runtime=scripted(spec,arm,partial=True),checker=checker,
                           probe=probe,compare=lambda v,a:compare(spec,v,a),limits=limits)
                results.append({"task":spec.id,**result})
    summary={"classification":"OFFLINE_SCRIPTED_MULTIFILE_NOT_MODEL_PERFORMANCE","tasks":len(TASKS),
             "paid_model_requests":0,"arms":{}}
    for arm in arms:
        rows=[r for r in results if r["arm"]==arm]
        summary["arms"][arm]={"accepted":sum(r["state"]=="REVIEW_REQUIRED" for r in rows),
            "independent_passed":sum(r["independent_passed"] for r in rows),
            "independent_tests":sum(r["independent_tests"] for r in rows),
            "scripted_requests":sum(r["requests"] for r in rows),
            "context_bytes":sum(r["context_bytes"] for r in rows),"edit_bytes":sum(r["edit_bytes"] for r in rows)}
    private_new(output/"summary.json",canonical({**summary,"results":results}))
    return summary


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--seed",type=int)
    parser.add_argument("--adaptive",action="store_true",help="Include the adaptive context/edit-format control arm")
    args=parser.parse_args()
    result=benchmark(args.output,seed=args.seed if args.seed is not None else secrets.randbits(128),adaptive=args.adaptive)
    print(json.dumps(result,sort_keys=True))
    raise SystemExit(int(any(a["accepted"]!=result["tasks"] for a in result["arms"].values())))
