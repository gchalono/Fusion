"""Render an opt-in native Fusion gate fragment, without installing or launching it.

FNXC:NativeIndependentGate 2026-12-20-08:08:
Reuse the native named-script gate rather than a competing review engine. The
command is built from fixed trusted executable/script paths and quoted arguments;
never include the acceptance seed itself in task settings or logs.
"""
import argparse
import json
from pathlib import Path
import shlex
import sys

from multifile_benchmark import TASKS


def fragment(task, seed_file, evidence_dir):
    if task not in {spec.id for spec in TASKS}:
        raise ValueError("unknown synthetic task")
    seed = Path(seed_file).absolute()
    evidence = Path(evidence_dir).absolute()
    gate = Path(__file__).resolve().with_name("native_worktree_gate.py")
    name = "fusion-independent-" + task
    command = shlex.join(["/usr/bin/env", "-i", "PATH=/usr/bin:/bin",
                          "HOME=/nonexistent", str(Path(sys.executable).resolve()),
                          "-E", "-s", "-B", str(gate), "--task", task,
                          "--seed-file", str(seed), "--evidence-dir", str(evidence)])
    return {"classification": "OPT_IN_SYNTHETIC_WORKFLOW_FRAGMENT_NOT_INSTALLED",
            "settings": {"scripts": {name: command}},
            "node": {"id": name, "kind": "gate", "column": "in-review",
                     "config": {"name": "Independent acceptance: " + task,
                                "scriptName": name, "gateMode": "gate",
                                "phase": "pre-merge", "toolMode": "readonly"}}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", required=True, choices=[spec.id for spec in TASKS])
    parser.add_argument("--seed-file", required=True, type=Path)
    parser.add_argument("--evidence-dir", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(fragment(args.task, args.seed_file, args.evidence_dir), sort_keys=True))
