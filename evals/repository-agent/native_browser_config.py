"""Render an opt-in browser script gate; never install or run it.

FNXC:NativeBrowserGate 2026-12-20-08:29:
Register a deterministic static-fixture journey as a normal blocking native
script step. Browser evidence is not a replacement for native review.
"""
import argparse
import json
from pathlib import Path
import shlex


def fragment(*, node, scenario, evidence, chromium, playwright):
    paths=[Path(p) for p in (node,scenario,evidence,chromium,playwright)]
    if any(not p.is_absolute() for p in paths):
        raise ValueError("absolute trusted paths required")
    name="fusion-static-browser"
    command=shlex.join(["/usr/bin/env","-i","PATH=/usr/bin:/bin",str(paths[0]),
        str(Path(__file__).resolve().with_name("native_browser_gate.mjs")),
        "--scenario",str(paths[1]),"--evidence-dir",str(paths[2]),
        "--chromium",str(paths[3]),"--playwright",str(paths[4])])
    return {"classification":"OPT_IN_SYNTHETIC_BROWSER_FRAGMENT_NOT_INSTALLED",
            "settings":{"scripts":{name:command}},
            "node":{"id":name,"kind":"gate","column":"in-review","config":{
                "name":"Static browser acceptance","scriptName":name,
                "gateMode":"gate","phase":"pre-merge","toolMode":"readonly"}}}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("node","scenario","evidence","chromium","playwright"):
        parser.add_argument("--"+arg,required=True)
    print(json.dumps(fragment(**vars(parser.parse_args())),sort_keys=True))
