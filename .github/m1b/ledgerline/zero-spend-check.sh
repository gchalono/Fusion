#!/usr/bin/env bash
# FNXC:M1LiveRun 2026-12-23-00:59:
# Credential-free check of the installed candidate CLI, run in the build job before any approval gate and needing no secret.
# Positive run: generated payload + effective scope with a dummy key and a cap below one request's reservation.
# It must stop as outcome=budget_exhausted with the FUSION_BUDGET_EXHAUSTED refusal, $0 committed and $0 usage, which proves every pre-planner gate (sandbox, assertScope, behavioralContract, checkSourceTree) accepted the inputs.
# Negative control: unmodified SPEC.md against the same effective scope must stop at "missing or mismatched operator source scope", also at $0.
# Assertions read the run record's outcome/failureReason fields, not a grep over the whole JSON: the record always contains a "budget" key and the task text.
# Exit codes are captured with `|| rc=$?` because GitHub runs steps under `bash -e`.
# Usage: zero-spend-check.sh FN NODE_BIN_DIR INPUT_DIR EVIDENCE_DIR WORK_DIR
set -uo pipefail
fn="$1"; nodebin="$2"; in="$3"; ev="$4"; work="$5"
: "${TEST_APP:?}" "${MODEL:?}" "${PRICE_INPUT:?}" "${PRICE_CACHED:?}" "${PRICE_OUTPUT:?}" "${MAX_OUTPUT_TOKENS:?}"
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ev" "$work/pos-runs" "$work/neg-runs"
run_fn() { # task-file ledger runs-dir out-json out-stderr
  env -i PATH="$nodebin:$(dirname "$fn"):/usr/bin:/bin" HOME="$HOME" LANG=C.UTF-8 OPENAI_API_KEY=m1-dummy \
    ${HTTPS_PROXY:+HTTPS_PROXY="$HTTPS_PROXY"} ${NODE_EXTRA_CA_CERTS:+NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"} \
    "$fn" run --repo "$TEST_APP" --base main --task-file "$1" --source-scope "$in/execution-task.md.scope.json" \
    --model "$MODEL" --max-cost-usd 0.000001 --price-input "$PRICE_INPUT" --price-cached "$PRICE_CACHED" --price-output "$PRICE_OUTPUT" \
    --max-output-tokens "$MAX_OUTPUT_TOKENS" --budget-ledger "$2" --no-browser-review --runs-dir "$3" --json > "$4" 2> "$5"
}
rc=0; run_fn "$in/execution-task.md" "$work/pos-ledger.json" "$work/pos-runs" "$ev/validate-run.json" "$ev/validate-run.stderr" || rc=$?
echo "positive run: fn exit $rc"; tail -n 20 "$ev/validate-run.stderr"
python3 -I "$here/zero-spend-verdict.py" positive "$rc" "$ev/validate-run.json" "$work/pos-ledger.json" || exit 1
nrc=0; run_fn "$in/SPEC.md" "$work/neg-ledger.json" "$work/neg-runs" "$ev/validate-negative.json" "$ev/validate-negative.stderr" || nrc=$?
echo "negative control: fn exit $nrc"; tail -n 5 "$ev/validate-negative.stderr"
python3 -I "$here/zero-spend-verdict.py" negative "$nrc" "$ev/validate-negative.json" "$work/neg-ledger.json" || exit 1
echo "zero-spend: effective scope accepted and refused at the first reservation; mismatched task refused by the scope check; \$0 committed" | tee "$ev/validate.txt"
