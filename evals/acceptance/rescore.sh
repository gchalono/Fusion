#!/usr/bin/env bash
# FNXC:Eval 2026-12-23-22:58:
# Score a csvstats candidate checkout with the sealed V1 and V2 checkers after verifying their pinned blob IDs.
# The sealed directory must live outside every Fusion checkout; this script never copies sealed content anywhere.
set -euo pipefail
sealed="$1"; checkout="$2"
declare -A pin=([check_csvstats_v1.py]=81923ce7cd7f661fd00870685559ddecefba3cb6 [check_csvstats_v2.py]=8341a1c25da7211252513a4a575b10ac3bd48b79)
for f in "${!pin[@]}"; do
  got=$(git hash-object "$sealed/$f")
  [[ "$got" == "${pin[$f]}" ]] || { echo "sealed checker $f blob $got != pinned ${pin[$f]}" >&2; exit 2; }
done
for v in v1 v2; do
  python3 -I "$sealed/check_csvstats_$v.py" "$checkout" | python3 -I -c '
import json,sys
d=json.load(sys.stdin); v=sys.argv[1]
print(v, "PASSED", str(d["passed"]) + "/" + str(d["total"]))
for k,r in d["requirements"].items():
    if not r["pass"]: print(f"  FAIL {k}")' "$v"
done
(cd "$checkout" && python3 -I -m unittest discover -q 2>&1 | tail -1 | sed 's/^/self-tests: /')
