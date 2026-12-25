"""Resolve a live-run assignment into control-owned inputs: task file, source scope and exact target base.

FNXC:SpecOnlySmoke 2026-12-25-22:09:
Operator directive (Artifex release): after smoke acceptance, run three independently selected demonstrations (A greenfield CLI, B bug fix in an existing codebase, C multi-file feature) with the same frozen engine and the same controls.
The assignment is the only new dispatch input. Everything it selects comes from the dispatching commit's control checkout, never from the candidate: the public task text, the source scope and the base in the authorized target repository.
"smoke" is the original spec-only task, unchanged: task.md plus make-scope.py at the pinned TEST_APP_BASE on main.
A, B and C live in assignments/<id>/ as task.md (public specification only; held-out checks stay with the independent evaluator and never enter this repository), scope.json and target.json.
A registered assignment is refused unless its scope is spec-only, quotes the task file exactly, names the target's exact base commit and authorizes at least one change; an unregistered one is refused outright.

Usage: resolve-assignment.py <control-dir> <assignment> <smoke-base-commit> <out-dir>
Writes <out-dir>/task.md and <out-dir>/scope.json and prints TASK_FILE, BASE_BRANCH and BASE_COMMIT lines for $GITHUB_ENV.
"""
import json
import pathlib
import re
import shutil
import subprocess
import sys

SHA = re.compile(r"^[0-9a-f]{40}$")
BRANCH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$")


def fail(message: str) -> None:
    print(f"::error title=Assignment refused::{message}", file=sys.stderr)
    sys.exit(1)


def main(control: str, assignment: str, smoke_base: str, out: str) -> None:
    ctl, dest = pathlib.Path(control), pathlib.Path(out)
    dest.mkdir(parents=True, exist_ok=True)
    task_out, scope_out = dest / "task.md", dest / "scope.json"
    if assignment == "smoke":
        if not SHA.fullmatch(smoke_base):
            fail("the smoke base commit must be a full 40-character SHA")
        shutil.copyfile(ctl / "task.md", task_out)
        subprocess.run([sys.executable, "-I", str(ctl / "make-scope.py"), str(task_out), smoke_base, str(scope_out)], check=True, stdout=subprocess.DEVNULL)
        branch, base = "main", smoke_base
    elif assignment in ("A", "B", "C"):
        src = ctl / "assignments" / assignment
        if not all((src / f).is_file() for f in ("task.md", "scope.json", "target.json")):
            fail(f"assignment {assignment} is not registered on this control commit (expected task.md, scope.json and target.json)")
        target = json.loads((src / "target.json").read_text(encoding="utf-8"))
        branch, base = target.get("base_branch", ""), target.get("base_commit", "")
        if not (isinstance(branch, str) and BRANCH.fullmatch(branch) and ".." not in branch) or not (isinstance(base, str) and SHA.fullmatch(base)):
            fail(f"assignment {assignment}: target.json needs a plain base_branch and a full 40-character base_commit")
        scope = json.loads((src / "scope.json").read_text(encoding="utf-8"))
        task = (src / "task.md").read_text(encoding="utf-8").strip()  # fn run trims --task-file text; scope.task must match exactly
        problems = [p for p, bad in (
            ("the scope must be spec-only (no checks)", "checks" in scope),
            ("scope.task does not match task.md exactly", scope.get("task") != task),
            ("scope.baseCommit does not match target.json base_commit", scope.get("baseCommit") != base),
            ("scope.baseFiles must list the base tree", not isinstance(scope.get("baseFiles"), list)),
            ("scope.changes must authorize at least one path", not isinstance(scope.get("changes"), dict) or not scope.get("changes")),
        ) if bad]
        if problems:
            fail(f"assignment {assignment}: " + "; ".join(problems))
        shutil.copyfile(src / "task.md", task_out)
        scope_out.write_text(json.dumps(scope, indent=2) + "\n", encoding="utf-8")
    else:
        fail(f"unknown assignment {assignment!r}")
    summary = {k: v for k, v in json.loads(scope_out.read_text(encoding="utf-8")).items() if k not in ("task", "baseFiles")}
    print(json.dumps({"assignment": assignment, "base_branch": branch, **summary}, indent=2), file=sys.stderr)
    print(f"TASK_FILE={task_out}\nBASE_BRANCH={branch}\nBASE_COMMIT={base}")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        fail("usage: resolve-assignment.py <control-dir> <assignment> <smoke-base-commit> <out-dir>")
    main(*sys.argv[1:5])
