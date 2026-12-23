#!/usr/bin/env bash
# discriminate-py.sh REPO_DIR BASE "REF_COMMITS" HIDDEN_FILE
# Proves the hidden acceptance fails on BASE and passes on BASE + the reference source diffs, then runs the upstream suite on the reference.
set -uo pipefail
repo="$1"; base="$2"; refs="$3"; hidden="$4"
w=$(mktemp -d -p "$PWD/work"); git -C "$repo" worktree add -q --detach "$w" "$base"
[ -n "${SETUP:-}" ] && (cd "$w" && eval "$SETUP")
cp "$hidden" "$w/tests/"; h="tests/$(basename "$hidden")"
t() { (cd "$w" && PYTHONPATH=src python3 -m pytest -q -p no:cacheprovider -o addopts= "$@" 2>&1 | tail -6; exit "${PIPESTATUS[0]}"); }
t "$h"; echo "BASE hidden exit=$?"
for c in $refs; do git -C "$repo" diff "$c^" "$c" -- src | (cd "$w" && git apply -3 2>&1 | grep -v cleanly) ; done
t "$h"; echo "REF hidden exit=$?"
t tests --ignore=tests/test_benchmarks.py; echo "REF full exit=$?"
echo "workdir=$w"
