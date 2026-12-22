#!/usr/bin/env python3
"""Public B10 source-control smoke, NOT private hidden benchmark acceptance.

Executes only author-created, SHA-pinned known candidate fixtures. The private
oracle, evaluator seed, independent expected-result scripts and model credentials
are not accessed and must never be put into this workflow.
"""
from __future__ import annotations
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

REPO = "https://github.com/gchalono/Fusion.git"
BASE = "0c8107dd1c37580140d9c045e28609306c6c7bbe"
PINNED = {
    "correct": "81d335ea659504d46957cf18c9303cae7d1bdc88",
    "incomplete": "d7cdaa5c30fe3161e5b6dff94a0f44774c2d2d89",
    "incorrect": "913cdea977a117ba7c38706c647770069c045e34",
    "hardcoded": "1830e5406f3cfad346c30da6938ff15a061913a8",
}
TASK = "packages/engine/src/autonomous-run/__tests__/fixtures/b10-calculator/calc.py"
SCRIPT = """
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location("fixture_calc",sys.argv[1])
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
a,b=int(sys.argv[2]),int(sys.argv[3])
print(json.dumps({"add":m.add(a,b),"subtract":m.subtract(a,b)},sort_keys=True))
"""

def run(*argv: str, cwd: Path, timeout: int = 45, env: dict | None = None) -> str:
    p = subprocess.run(list(argv), cwd=cwd, env=env, capture_output=True,
                       text=True, check=False, timeout=timeout)
    if p.returncode:
        raise RuntimeError(f"{argv[0]} returned {p.returncode}: {p.stderr[-400:]}")
    return p.stdout.strip()

def main() -> None:
    # The checked-out source contains NO model-produced or third-party code
    # for this task. This does not authorize running unknown candidates without
    # the qualified OS sandbox required by the private benchmark.
    env = {**os.environ, "GIT_LFS_SKIP_SMUDGE": "1",
           "GIT_TERMINAL_PROMPT": "0", "PYTHONDONTWRITEBYTECODE": "1"}
    with tempfile.TemporaryDirectory(prefix="fusion-b10-known-controls-") as root:
        parent = Path(root)
        store = parent / "source"
        run("git", "clone", "--quiet", "--no-checkout", "--depth=1",
            "--branch", "codex/benchmark-b10-reference", REPO, str(store),
            cwd=parent, timeout=100, env=env)
        run("git", "sparse-checkout", "init", "--cone", cwd=store, env=env)
        run("git", "sparse-checkout", "set", TASK.rsplit("/", 1)[0], cwd=store, env=env)
        observations = {}
        for name, sha in PINNED.items():
            # Fetch the immutable named candidate commit, then verify it
            # byte-for-byte against the preapproved identity; branch drift
            # cannot silently alter this control experiment.
            source_kind = "reference" if name == "correct" else name
            run("git", "fetch", "--quiet", "--depth=1", "origin",
                f"refs/heads/codex/benchmark-b10-{source_kind}", cwd=store, env=env, timeout=100)
            actual = run("git", "rev-parse", "FETCH_HEAD", cwd=store, env=env)
            assert actual == sha, f"source drift for B10/{name}"
            checkout = parent / name
            run("git", "worktree", "add", "--quiet", "--detach", str(checkout), sha,
                cwd=store, env=env, timeout=100)
            source = checkout / TASK
            assert source.is_file(), f"no task fixture in {name}"
            assert run("git", "rev-parse", "HEAD", cwd=checkout, env=env) == sha
            # Two PUBLIC examples and one additional public fixture. A
            # hardcoded candidate can legitimately pass visible examples
            # and must still be rejected by independent hidden evaluation.
            observations[name] = []
            for a, b in ((5, 3), (-1, 1), (11, 7)):
                cmd = subprocess.run([sys.executable, "-I", "-S", "-B", "-c",
                                      SCRIPT, str(source), str(a), str(b)],
                                     cwd=checkout, env={"PATH": "/usr/bin:/bin",
                                     "PYTHONDONTWRITEBYTECODE": "1"},
                                     capture_output=True, text=True, timeout=5)
                try:
                    actual = json.loads(cmd.stdout) if cmd.returncode == 0 else None
                except json.JSONDecodeError:
                    actual = None
                passed = actual == {"add": a+b, "subtract": a-b}
                observations[name].append({"publicCase": [a, b], "passed": passed})
        assert all(x["passed"] for x in observations["correct"])
        for name in ("incomplete", "incorrect", "hardcoded"):
            assert not all(x["passed"] for x in observations[name]), f"{name} escaped public control"
        assert observations["hardcoded"][0]["passed"] and observations["hardcoded"][1]["passed"]
        print(json.dumps({"schema": "fusion-b10-public-controls-v1",
                          "source": BASE, "controls": PINNED,
                          "observations": observations, "paidInference": 0,
                          "privateAcceptanceQualified": False}, indent=2))

if __name__ == "__main__":
    main()
