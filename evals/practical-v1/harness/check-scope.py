#!/usr/bin/env python3
"""check-scope.py SCOPE_JSON TASK_FILE REPO — offline replica of Fusion's assertScope/authorizedBase rules (source-scope.ts @ 0af5e3f6), so a malformed scope is caught before any billable run."""
import json, re, subprocess, sys
scope, task_file, repo = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
task = open(task_file).read().strip()
valid = lambda p: isinstance(p, str) and re.fullmatch(r"[A-Za-z0-9._@+/-]+", p) and all(s and s != "." and s != ".." and s.lower() != ".git" for s in p.split("/"))
GEN = ["__pycache__/", "*.pyc", "*.tsbuildinfo", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", "node_modules/", ".venv/", "venv/", ".next/", ".nuxt/", ".eslintcache", ".coverage", "coverage/", ".DS_Store", ".pi/", ".fusion/"]
gen = lambda p: any(p.split("/")[-1].endswith(g[1:]) if g.startswith("*.") else g.rstrip("/") in p.split("/") for g in GEN)
ci = re.compile(r"(^|/)(\.github|\.circleci|\.gitlab-ci\.yml|\.gitattributes|\.gitmodules|Jenkinsfile|azure-pipelines\.yml)(/|$)", re.I)
base = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
tree = subprocess.check_output(["git", "-C", repo, "ls-tree", "-r", "--full-tree", "HEAD"], text=True).splitlines()
errs = []
if scope["task"] != task or not task: errs.append("task text differs from the trimmed task file")
if scope["baseCommit"] != base or not re.fullmatch(r"[a-f0-9]{40}", scope["baseCommit"]): errs.append("baseCommit")
if not all(valid(p) for p in scope["baseFiles"]): errs.append("invalid baseFiles path")
if not scope["changes"]: errs.append("empty changes")
for p, a in scope["changes"].items():
    if not valid(p) or a not in ("A", "M") or (a == "M") != (p in scope["baseFiles"]) or gen(p) or ci.search(p): errs.append(f"bad change {p}")
names = [l.split("\t", 1)[1] for l in tree]
if any(not l.startswith(("100644 blob", "100755 blob")) for l in tree): errs.append("non-regular tree entry")
if sorted(names) != sorted(scope["baseFiles"]): errs.append("baseFiles differ from the base tree")
print(json.dumps({"ok": not errs, "errors": errs[:10]})); sys.exit(1 if errs else 0)
