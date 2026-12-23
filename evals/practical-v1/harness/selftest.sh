#!/usr/bin/env bash
# selftest.sh SRC_DIR SEALED_DIR OUT_DIR [PYTHONPATH_EXTRA]
# Scorer self-test: every task must score non-accepted at its base and accepted at its reference.
# SRC_DIR holds clones of humanize, tablib, slugify and flask; reference = upstream fix commits, or the sealed reference.patch for the flaskr tasks.
set -uo pipefail
src="$1"; sealed="$2"; out="$3"; extra="${4:-}"
here="$(cd "$(dirname "$0")" && pwd)"; man="$here/../manifest.json"
mkdir -p "$out"; work="$(mktemp -d)"
checkout() { # repo base -> dir
  local d="$work/$1-$RANDOM"; git -C "$src/$2" worktree add -q --detach "$d" "$3"; echo "$d"; }
row() { python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(sys.argv[2], sys.argv[3], r.get("outcome"), r.get("requirements_satisfied"), "regression", r.get("regression",{}).get("passed"), "/", r.get("regression",{}).get("total"))' "$1" "$2" "$3"; }
for t in H-BUG H-PAR S-FEAT T-DISC T-RECOV F-FULL F-DEP; do
  repo=$(python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); t=[x for x in m["tasks"] if x["id"]==sys.argv[2]][0]; print(t["repo"].rsplit("/",1)[1]); print(t.get("base") or t["base_split"]["split_commit"]); f=t.get("upstream_fix"); print(" ".join(f) if isinstance(f,list) else (f or ""))' "$man" "$t")
  name=$(sed -n 1p <<<"$repo"); base=$(sed -n 2p <<<"$repo"); fixes=$(sed -n 3p <<<"$repo")
  b=$(checkout "$t-base" "$name" "$base"); r=$(checkout "$t-ref" "$name" "$base")
  if [ -n "$fixes" ]; then for c in $fixes; do git -C "$src/$name" diff "$c^" "$c" -- src index.js index.d.ts | git -C "$r" apply; done
  else git -C "$r" apply "$sealed/$(tr 'A-Z' 'a-z' <<<"$t")/reference.patch"; fi
  for side in base ref; do d=$b; [ $side = ref ] && d=$r
    for nm in node_modules; do [ -e "$EVAL_NODE_MODULES" ] 2>/dev/null && [ "$name" = slugify ] && ln -sfn "$EVAL_NODE_MODULES" "$d/node_modules"; done
    python3 "$here/score.py" --task "$t" --checkout "$d" --sealed "$sealed" --pythonpath "$extra" --out "$out/$t-$side.json" >/dev/null
    row "$out/$t-$side.json" "$t" "$side"
  done
done
