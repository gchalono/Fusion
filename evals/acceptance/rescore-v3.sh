#!/usr/bin/env bash
# FNXC:Eval 2026-12-24-01:48:
# Score a csvstats candidate checkout with the sealed V1, V2 and V3 checkers after verifying their pinned blob IDs.
# rescore.sh (V1+V2) is preserved unchanged; this script adds V3 alongside them. Sealed content is never copied anywhere.
set -euo pipefail
sealed="$1"; checkout="$2"
declare -A pin=([check_csvstats_v1.py]=81923ce7cd7f661fd00870685559ddecefba3cb6 [check_csvstats_v2.py]=8341a1c25da7211252513a4a575b10ac3bd48b79 [check_csvstats_v3.py]=2531aa160f16c1bccba5443b68a63ea9d39bba2e)
for f in "${!pin[@]}"; do
  got=$(git hash-object "$sealed/$f")
  [[ "$got" == "${pin[$f]}" ]] || { echo "sealed checker $f blob $got != pinned ${pin[$f]}" >&2; exit 2; }
done
echo "tree: $(git -C "$checkout" rev-parse 'HEAD^{tree}' 2>/dev/null || echo unknown)"
for v in v1 v2 v3; do
  python3 -I "$sealed/check_csvstats_$v.py" "$checkout" | python3 -I -c '
import json,sys
d=json.load(sys.stdin); v=sys.argv[1]
print(v, "PASSED", str(d["passed"]) + "/" + str(d["total"]))
for k,r in d["requirements"].items():
    if not r["pass"]: print("  FAIL " + k.split()[0])' "$v"
done
(cd "$checkout" && python3 -I -m unittest discover -q 2>&1 | tail -1 | sed 's/^/self-tests: /')
