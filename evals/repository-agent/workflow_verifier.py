"""Opt-in independent verification command for the synthetic multi-file catalog.

FNXC:IndependentWorkflowGate 2026-12-20-07:39:
Expose an exit-code gate for Fusion's existing script-step mechanism, with
trusted source/fixtures and a candidate patch as inputs. This is not installed
in the native workflow or a generic verifier for arbitrary applications.
"""
import argparse
import json
from pathlib import Path
import tempfile

from benchmark_suite import compare
from benchmark_tasks import cases
from repo_acceptance import grade
from repository_agent import Refused, canonical, digest
from requirement_evidence import Requirement, Specification
from sandbox import run_benchmark_probe


def verify(snapshot, patch, vectors, objective, *, probe, compare_answers, timeout=25):
    report=grade(snapshot,patch,vectors,probe=probe,compare_answers=compare_answers,timeout=timeout)
    candidate=digest(canonical(report["candidate_manifest"]))
    spec=Specification([Requirement("behavior",objective,("independent_cases",))])
    evidence=[{"requirement":"behavior","version":spec.versions["behavior"],
               "criterion":"independent_cases","candidate":candidate,
               "verifier":"independent-acceptance","passed":report["independent_acceptance"],
               "artifact":digest(canonical(report))}]
    gate=spec.gate(candidate,evidence,{"independent-acceptance"})
    return {"grade":report,"evidence":evidence,"gate":gate}


def main():
    from multifile_benchmark import TASKS, fixture
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task",required=True,choices=[s.id for s in TASKS])
    parser.add_argument("--patch",required=True,type=Path)
    parser.add_argument("--seed-file",required=True,type=Path,
                       help="Operator-owned acceptance seed text, outside the candidate checkout")
    args=parser.parse_args()
    spec=next(s for s in TASKS if s.id==args.task)
    try:
        if args.patch.is_symlink() or args.seed_file.is_symlink() or args.patch.stat().st_size>524288 or args.seed_file.stat().st_size>128:
            raise Refused("invalid_input_file")
        seed=int(args.seed_file.read_text())
        vectors=cases(spec,seed)
        with tempfile.TemporaryDirectory(prefix="fusion-gate-") as tmp:
            snapshot=fixture(spec,Path(tmp)/"repo")
            result=verify(snapshot,args.patch.read_bytes(),vectors,spec.objective,
                          probe=run_benchmark_probe,compare_answers=lambda v,a:compare(spec,v,a))
        print(json.dumps({"accepted":result["gate"]["accepted"],"passed":result["grade"]["passed"],
                          "tests":result["grade"]["tests"],"specification":result["gate"]["specification"],
                          "candidate":result["gate"]["candidate"]},sort_keys=True))
        return 0 if result["gate"]["accepted"] else 1
    except (Refused,OSError,ValueError):
        print(json.dumps({"accepted":False,"state":"INCOMPLETE"}))
        return 2


if __name__=="__main__":
    raise SystemExit(main())
