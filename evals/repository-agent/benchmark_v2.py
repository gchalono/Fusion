"""Offline successor catalog and edge-case-oriented repair profile.

FNXC:RepositoryBenchmark 2026-12-19-18:50:
Keep the original signed run intact. Public development examples follow the
published requirements, not the previous run's private cases. Fifty new
problems are separately classified from the ten previously exercised tasks.
This CLI runs only authored positive controls; it cannot contact a provider.
"""
import argparse
from dataclasses import replace
import json
from pathlib import Path
import secrets

import batch_repair
import benchmark_suite
from benchmark_tasks import TASKS
from benchmark_v2_tasks import NEW_TASKS

CLASSIFICATION = "OFFLINE_SCRIPTED_BENCHMARK_V2_NOT_MODEL_PERFORMANCE"

# Authored from objective text only, not from the earlier held-out vectors.
EXTRA_PUBLIC = {
    "normalize-slug": ("", " A\n\tB  C ", "x-y Z"),
    "stable-deduplicate": (["Straße", "STRASSE", "Z"], ["", " ", " X "], ["one"]),
    "interval-coverage": (
        [], [[-12,-9],[-4,-1],[3,6]], [[-5,10],[-2,3],[0,0]],
        [[2,6],[2,3],[2,6]], [[9,9],[-2,0],[0,2]],
        [[8,12],[-8,-3],[1,5],[4,9]], [[-10,-10],[6,6]],
    ),
    "page-offset": (([1,2],3,1), ([1,2],1,0), ([],1,1), ([1,2,3],1,10)),
    "invoice-cents": (([[123,0],[55,2]],10000), ([[99,3],[50,2]],0), ([[1,1],[1,1]],5000)),
    "stock-reservation": (({"x":2},[["x",-1],["x",2],["x",1]]), ({"a":1},[["b",1],["a",1]])),
    "dependency-closure": (({"a":["b"],"b":["c"],"c":["a","d"]},"a"), ({"a":["missing"]},"a")),
    "rolling-sum": (([],1), ([4,-9,2],3), ([4,-9,2],4), ([4,-9,2],-1)),
    "lexical-path": ("/a/../../b/../", "/a//b/./../c", "/.hidden/..name"),
    "latest-events": ([["a",5,"old"],["a",5,"new"],["a",4,"stale"]], [["b",-1,"x"],["a",-2,"y"]]),
}
def development(spec, additional=()):
    # FNXC:RepositoryBenchmark 2026-12-19-18:56:
    # The live interval candidate sorted its input in place. Independent
    # acceptance already checked nonmutation, but v1 did not consistently
    # disclose that requirement. Make it explicit for every successor task.
    return replace(spec, objective=spec.objective+" Leave input data unchanged.",
                   public_inputs=spec.public_inputs+tuple(additional), check_unchanged=True)


OLD = tuple(development(spec, EXTRA_PUBLIC[spec.id]) for spec in TASKS)
CATALOG = {spec.id:spec for spec in (*OLD,*(development(s) for s in NEW_TASKS))}
if len(CATALOG) != 60 or len(NEW_TASKS) != 50:
    raise RuntimeError("unexpected benchmark catalog size")


def run(output, *, seed, selected=None, **kwargs):
    return benchmark_suite.run_offline(output, seed=seed, selected=selected,
        catalog=CATALOG, system=batch_repair.EDGE_CASE_SYSTEM,
        classification=CLASSIFICATION, **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--seed", type=int)
    parser.add_argument("--cohort", choices=("all","development","new"), default="all")
    args = parser.parse_args()
    selected = None
    if args.cohort == "development":
        selected = [s.id for s in OLD]
    elif args.cohort == "new":
        selected = [s.id for s in NEW_TASKS]
    summary = run(args.output, seed=args.seed if args.seed is not None else secrets.randbits(128),
                  selected=selected)
    print(json.dumps({k:v for k,v in summary.items() if k!="results"}, sort_keys=True))
    return 0 if summary["tasks"] == summary["independent_accepted"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
