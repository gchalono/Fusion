#!/usr/bin/env bash
# score-result.sh DISPATCH_ID TASK ARM — fetch eval-results/<id>/<task>-<arm>, score it privately with the sealed acceptance, score the
# unchanged start commit the same way (so pre-existing passes earn no credit), then compute metrics. A run that delivered nothing is scored as its start tree.
set -uo pipefail
id="$1"; task="$2"; arm="$3"; E=/tmp/claude-0/s/588666446871/scratchpad/eval; H=/tmp/claude-0/s/588666446871/scratchpad/wt-eval/evals/practical-v1/harness
case "$task" in H-*) S=humanize;; S-*) S=slugify;; T-*) S=tablib;; F-*) S=flask;; *) echo "unknown task"; exit 2;; esac
G="$E/src/$S"; R="$E/results/$id/$task-$arm"
for w in checkout base; do [ -d "$R/$w" ] && git -C "$G" worktree remove --force "$R/$w" 2>/dev/null; git -C "$E/src/humanize" worktree remove --force "$R/$w" 2>/dev/null; done
rm -rf "$R"; mkdir -p "$R"; git -C "$G" worktree prune
git -C "$G" fetch -q https://github.com/gchalono/Fusion.git "eval-results/$id/_records" || { echo "no records ref"; exit 2; }
git -C "$G" archive FETCH_HEAD "$task-$arm" | tar -x -C "$R" && mv "$R/$task-$arm" "$R/records"
start=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['start'])" "$R/records/arm.json")
if git -C "$G" fetch -q https://github.com/gchalono/Fusion.git "eval-results/$id/$task-$arm" 2>/dev/null; then
  git -C "$G" worktree add -q --detach "$R/checkout" FETCH_HEAD; echo "delivered=$(git -C "$R/checkout" rev-parse HEAD)" > "$R/delivered.txt"
else
  git -C "$G" worktree add -q --detach "$R/checkout" "$start"; echo "delivered=none (scored start tree $start)" > "$R/delivered.txt"
fi
git -C "$G" worktree add -q --detach "$R/base" "$start"
for w in checkout base; do
  [ "$task" = S-FEAT ] && ln -sfn "$E/work/slugify/node_modules" "$R/$w/node_modules"
  python3 "$H/score.py" --task "$task" --checkout "$R/$w" --sealed "$E/sealed" --pythonpath "$E/site" --out "$R/score-$w.json" > /dev/null
done
mv "$R/score-checkout.json" "$R/score.json"
python3 "$H/metrics.py" "$R/records" "$R/score.json" "$R/score-base.json" > "$R/metrics.json"
cat "$R/delivered.txt" "$R/metrics.json"
