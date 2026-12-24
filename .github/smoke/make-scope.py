"""FNXC:SpecOnlySmoke 2026-12-23-19:40: builds the spec-only source scope (no behavioral checks) from the task file and the target's base commit."""
import json, sys
task_file, base_commit, out = sys.argv[1:4]
task = open(task_file, encoding="utf-8").read().strip()  # fn run trims --task-file text; scope.task must match exactly
files = ["csvstats/__init__.py", "csvstats/__main__.py", "csvstats/stats.py", "csvstats/cli.py",
         "tests/__init__.py", "tests/test_stats.py", "tests/test_cli.py", "README.md"]
scope = {"task": task, "baseCommit": base_commit, "baseFiles": [], "changes": {f: "A" for f in files},
         "expansion": {"paths": ["csvstats/", "tests/"], "maxFiles": 4}}
open(out, "w", encoding="utf-8").write(json.dumps(scope, indent=2) + "\n")
print(json.dumps({k: v for k, v in scope.items() if k != "task"}, indent=2))
