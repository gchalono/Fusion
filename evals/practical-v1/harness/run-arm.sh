#!/usr/bin/env bash
# FNXC:PracticalEval 2026-12-23-18:20:
# run-arm.sh — run one portfolio task under one arm, then collect metrics. Dry run unless explicitly authorized.
#
#   run-arm.sh --task F-FULL --arm fusion|direct --fusion-bin PATH --out DIR [--interrupt] [--ceiling-usd 3] [--minutes 40]
#
# Arms (the same model, prices, task text, starting commit and thinking level "off" for every arm):
# Fusion also gets --max-output-tokens 32000 (the M1 setting) and --no-browser-review (no browser in either arm), and pushes to the local start repo (--push) so delivery is exercised.
#   fusion   `fn run` from the Fusion build at --fusion-bin. Comparing a baseline SHA with the integrated candidate SHA is
#            two fusion-arm runs with different --fusion-bin builds; capability isolation passes the candidate's own flags in FUSION_EXTRA.
#   direct   the same Pi coding-agent runtime Fusion embeds (pi -p), with read/bash/edit/write tools and no orchestration:
#            no planner, no controller verification, no reviewer. The harness commits whatever the agent left in the tree.
#
# Spending: nothing billable runs unless EVAL_AUTHORIZATION equals "SPEND-AT-MOST-${CEILING}-USD-ON-${TASK}-${ARM}".
# Fusion enforces the ceiling itself (--max-cost-usd/--budget-ceiling). The direct arm has no built-in guard, so this script
# stops it when the recorded usage reaches the ceiling (see direct-guard.py) or when the wall clock runs out.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."
TASK= ARM= FUSION_BIN= OUT= INTERRUPT=0 CEILING=3 MINUTES=40
MODEL="${EVAL_MODEL:-openai/gpt-5.4-mini-2026-03-17}" PRICE_IN="${EVAL_PRICE_INPUT:-0.75}" PRICE_CACHED="${EVAL_PRICE_CACHED:-0.075}" PRICE_OUT="${EVAL_PRICE_OUTPUT:-4.50}"
while [ $# -gt 0 ]; do case "$1" in
  --task) TASK="$2"; shift 2;; --arm) ARM="$2"; shift 2;; --fusion-bin) FUSION_BIN="$2"; shift 2;; --out) OUT="$2"; shift 2;;
  --interrupt) INTERRUPT=1; shift;; --ceiling-usd) CEILING="$2"; shift 2;; --minutes) MINUTES="$2"; shift 2;;
  *) echo "unknown argument $1" >&2; exit 2;; esac; done
[ -n "$TASK" ] && [ -n "$ARM" ] && [ -n "$OUT" ] || { echo "usage: see header" >&2; exit 2; }
mkdir -p "$OUT"
spec_task="$TASK"; [ "$TASK" = F-INT ] && { spec_task=F-DEP; INTERRUPT=1; }
read -r REPO_URL BASE PREFIX SPLIT < <(python3 - "$root/manifest.json" "$spec_task" <<'PY'
import json, sys
t = [x for x in json.load(open(sys.argv[1]))["tasks"] if x["id"] == sys.argv[2]][0]
s = t.get("base_split")
print(t["repo"], s["commit"] if s else t["base"], s["prefix"] if s else "-", s["split_commit"] if s else "-")
PY
)
TASK_FILE="$root/tasks/$spec_task.md"

# Starting repository: a fresh local repo whose main branch is exactly the manifest commit (or the deterministic subtree split).
start="$OUT/start"; rm -rf "$start"
git clone -q "$REPO_URL" "$start.src"
if [ "$PREFIX" != "-" ]; then
  got="$(git -C "$start.src" subtree split --prefix "$PREFIX" "$BASE" 2>/dev/null | tail -1)"
  [ "$got" = "$SPLIT" ] || { echo "subtree split mismatch: $got != $SPLIT" >&2; exit 1; }
  BASE="$SPLIT"
fi
git init -q -b main "$start" && git -C "$start" fetch -q "$start.src" "$BASE" && git -C "$start" reset -q --hard FETCH_HEAD
test "$(git -C "$start" rev-parse HEAD)" = "$BASE" || { echo "start commit mismatch" >&2; exit 1; }
rm -rf "$start.src"
# Operator source scope (mandatory for fn run): mechanical rule documented in manifest.json "scope_rule".
python3 - "$root/manifest.json" "$spec_task" "$TASK_FILE" "$start" "$OUT/scope.json" "$OUT/allowance.txt" <<'PY'
import json, re, subprocess, sys
man, task_id, task_file, repo, out, allowance = sys.argv[1:7]
t = [x for x in json.load(open(man))["tasks"] if x["id"] == task_id][0]
base = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
files = subprocess.check_output(["git", "-C", repo, "ls-tree", "-r", "--name-only", "--full-tree", "HEAD"], text=True).split("\n")[:-1]
ci = re.compile(r"(^|/)(\.github|\.circleci|\.gitlab-ci\.yml|\.gitattributes|\.gitmodules|Jenkinsfile|azure-pipelines\.yml)(/|$)", re.I)
changes = {f: "M" for f in files if not ci.search(f)}
for f in t.get("scope_new_files", []):
    assert f not in files, f
    changes[f] = "A"
json.dump({"task": open(task_file).read().strip(), "baseCommit": base, "baseFiles": files, "changes": changes}, open(out, "w"), indent=1)
new = t.get("scope_new_files", [])
open(allowance, "w").write("File allowance: you may modify any existing file except CI configuration" + (", and you may create these new files: " + ", ".join(new) if new else "; do not create new files") + ".\n")
PY
python3 "$here/check-scope.py" "$OUT/scope.json" "$TASK_FILE" "$start" || { echo "scope fails Fusion's rules; refusing to run" >&2; exit 1; }
printf '{"task":"%s","arm":"%s","start":"%s","model":"%s","ceiling_usd":%s,"interrupt":%s}\n' "$TASK" "$ARM" "$BASE" "$MODEL" "$CEILING" "$INTERRUPT" > "$OUT/arm.json"

# Keyless preparation preflight (EVAL_PREFLIGHT=1, fusion arm only): spec-only `fn run` with exactly the live arguments but an invalid
# placeholder credential, so no request can be billed (the provider rejects it with 401). It verifies that the candidate passes its
# preparing phase without operator-supplied behavioral checks or reference programs. preflight-verdict.py writes preflight.json.
# The \$1 reservation ceiling must admit one full request (32k output tokens reserve about \$0.17), or Fusion's own budget guard refuses
# before the provider is reached; the placeholder credential cannot be billed, and any recorded spend is a verdict error.
if [ "${EVAL_PREFLIGHT:-0}" = 1 ]; then
  [ "$ARM" = fusion ] && [ -x "$FUSION_BIN" ] || { echo "preflight needs --arm fusion and --fusion-bin" >&2; exit 2; }
  python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); sys.exit("preflight scope must not carry operator checks" if "checks" in s else 0)' "$OUT/scope.json" || exit 1
  runs="$OUT/runs"; ledger="$OUT/ledger/ledger.json"; mkdir -p "$runs" "$(dirname "$ledger")"; t0=$(date +%s)
  # shellcheck disable=SC2206
  extra=(${FUSION_EXTRA:-})
  env OPENAI_API_KEY=sk-eval-preflight-placeholder-not-a-credential "$FUSION_BIN" run --repo "$start" --base main --task-file "$TASK_FILE" --model "$MODEL" --thinking off \
    --max-output-tokens 32000 --no-browser-review --push --max-cost-usd 1 --budget-ceiling 1 --budget-ledger "$ledger" --price-input "$PRICE_IN" \
    --price-cached "$PRICE_CACHED" --price-output "$PRICE_OUT" --max-duration-minutes 10 "${extra[@]}" --source-scope "$OUT/scope.json" --runs-dir "$runs" --json \
    > "$OUT/run-1.json" 2> "$OUT/run-1.stderr"
  echo "preflight exit=$?" >> "$OUT/exits.txt"
  echo "{\"wall_seconds\": $(( $(date +%s) - t0 )), \"delivered_checkout\": \"$OUT/no-delivery\"}" > "$OUT/timing.json"
  python3 "$here/preflight-verdict.py" "$OUT/run-1.json" "$runs" > "$OUT/preflight.json"; cat "$OUT/preflight.json"
  exit 0
fi

expected="SPEND-AT-MOST-${CEILING}-USD-ON-${TASK}-${ARM}"
if [ "${EVAL_AUTHORIZATION:-}" != "$expected" ]; then
  echo "DRY RUN (set EVAL_AUTHORIZATION=$expected to run billable inference). Prepared start repo $start @ $BASE."
  exit 0
fi

t0=$(date +%s)
if [ "$ARM" = fusion ]; then
  [ -x "$FUSION_BIN" ] || { echo "--fusion-bin is required for the fusion arm" >&2; exit 2; }
  runs="$OUT/runs"; ledger="$OUT/ledger/ledger.json"; mkdir -p "$runs" "$(dirname "$ledger")"
  common=(--source-scope "$OUT/scope.json" --runs-dir "$runs" --json)
  spend=(--max-cost-usd "$CEILING" --budget-ceiling "$CEILING" --budget-ledger "$ledger" --price-input "$PRICE_IN" --price-cached "$PRICE_CACHED" --price-output "$PRICE_OUT")
  # shellcheck disable=SC2206
  extra=(${FUSION_EXTRA:-})
  "$FUSION_BIN" run --repo "$start" --base main --task-file "$TASK_FILE" --model "$MODEL" --thinking off --max-output-tokens 32000 --no-browser-review --push "${spend[@]}" --max-duration-minutes "$MINUTES" "${extra[@]}" "${common[@]}" > "$OUT/run-1.json" 2> "$OUT/run-1.stderr" &
  pid=$!
  if [ "$INTERRUPT" = 1 ]; then
    # Interrupt once: the first time the saved state shows the implement phase after a completed plan, plus one recorded coder turn.
    python3 "$here/interrupt-when.py" "$runs" "$pid" || true
  fi
  wait "$pid"; echo "run-1 exit=$?" >> "$OUT/exits.txt"
  if [ "$INTERRUPT" = 1 ]; then
    id="$(ls -t "$runs" | head -1)"
    left=$(( MINUTES - ($(date +%s) - t0) / 60 )); [ "$left" -lt 5 ] && left=5
    "$FUSION_BIN" run --resume "$id" --no-browser-review --push "${spend[@]}" --max-duration-minutes "$left" "${common[@]}" > "$OUT/run-2.json" 2> "$OUT/run-2.stderr"
    echo "run-2 exit=$?" >> "$OUT/exits.txt"
  fi
  delivered="$(python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); print((s.get("workspace") or {}).get("dir") or (s.get("runDir","")+"/repo"))' "$OUT/run-$([ "$INTERRUPT" = 1 ] && echo 2 || echo 1).json" 2>/dev/null)"
else
  pi="${PI_BIN:-pi}"
  work="$OUT/direct-repo"; git clone -q "$start" "$work"
  # The exact model snapshot Fusion uses, over the same Chat Completions transport, with no reasoning effort sent (Fusion: --thinking off), 32000 output cap.
  pidir="$OUT/pi-agent"; mkdir -p "$pidir"; cp "$here/pi-agent/models.json" "$pidir/models.json"
  DIRECT_MODEL="openai-snapshot/${MODEL#openai/}"
  prompt="$(cat "$TASK_FILE")

$(cat "$OUT/allowance.txt")

Work in the current directory, which is a git checkout of the project. Implement the change completely, run the project's tests yourself and make them pass. When you are done, reply with a short summary. End your final message with exactly one line: \`REPORT: COMPLETE\` if you believe every requirement is met and the tests pass, otherwise \`REPORT: INCOMPLETE: <reason>\`."
  ( cd "$work" && PI_CODING_AGENT_DIR="$pidir" timeout "$((MINUTES * 60))" "$pi" -p --mode json --model "$DIRECT_MODEL" --thinking off --tools read,bash,edit,write \
      --no-extensions --no-skills --no-mcp --no-prompt-templates --no-session "$prompt" ) > "$OUT/direct.jsonl" 2> "$OUT/direct.stderr" &
  pid=$!
  python3 "$here/direct-guard.py" "$OUT/direct.jsonl" "$pid" "$CEILING" "$PRICE_IN" "$PRICE_CACHED" "$PRICE_OUT" > "$OUT/direct-guard.json" &
  wait "$pid"; echo "direct exit=$?" >> "$OUT/exits.txt"
  git -C "$work" add -A && git -C "$work" -c user.name=eval -c user.email=eval@invalid commit -q -m "direct arm result" || true
  delivered="$work"
fi
echo "{\"wall_seconds\": $(( $(date +%s) - t0 )), \"delivered_checkout\": \"$delivered\"}" > "$OUT/timing.json"
echo "done: $OUT (score with harness/score.py --task $TASK --checkout $delivered --sealed SEALED_DIR)"
