# shellcheck shell=bash
# FNXC:M1LiveRun 2026-12-23-03:06:
# Claude-2 startup audit: the exact-command preflight refuses at the first reservation (sub-request ceiling), so nothing after an ACCEPTED reservation runs before approval: takeDispatch, request serialization, Authorization header construction, HTTP client entry.
# This runs the installed fn with the exact live argv (live-command.sh) at the LIVE ceiling and a dummy key; dispatch-boundary.mjs captures the first provider request inside fetch and exits 97 before any byte is sent.
# Fresh runs/ledger/evidence directories, because one recording file and one ledger belong to one run (the exact-command preflight already used EV/exchanges.json and LEDGER).
# Same umask as the billable step. No delivery token. Call after m1_controller_setup has configured the credential helper.
# usage: dispatch-boundary-check.sh   (env: RUNNER_TEMP PREFIX TEST_APP MODEL PRICE_* MAX_OUTPUT_TOKENS MAX_DURATION_MINUTES MAX_COST_USD)
set -uo pipefail
umask 077
d="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export RUNS="$RUNNER_TEMP/m1-db-runs" LEDGER="$RUNNER_TEMP/m1-db-ledger/ledger.json" EV="$RUNNER_TEMP/m1-db-evidence"
# shellcheck source=live-command.sh
source "$d/live-command.sh"
m1_controller_setup || exit 1
m1_live_command "$MAX_COST_USD" || exit 1
printf '%q ' fn "${M1_START[@]}" "${M1_COMMON[@]}" > "$EV/dispatch-boundary-argv.txt"
rc=0
OPENAI_API_KEY=m1-dispatch-dummy controller env NODE_OPTIONS="--import=$d/dispatch-boundary.mjs" \
  M1_DISPATCH_CAPTURE="$EV/dispatch-capture.json" M1_DISPATCH_EXPECT_KEY=m1-dispatch-dummy \
  "$PREFIX/bin/fn" "${M1_START[@]}" "${M1_COMMON[@]}" > "$EV/dispatch-run.json" 2> "$EV/dispatch-run.stderr" || rc=$?
tail -n 40 "$EV/dispatch-run.stderr"
cp "$LEDGER" "$EV/dispatch-ledger.json" 2>/dev/null || true
python3 -I "$d/dispatch-verdict.py" "$rc" "$EV/dispatch-capture.json" "$LEDGER" "${MODEL#openai/}" "$PRICE_INPUT" "$PRICE_CACHED" "$PRICE_OUTPUT" "$MAX_OUTPUT_TOKENS" "$MAX_COST_USD" "$THINKING"
