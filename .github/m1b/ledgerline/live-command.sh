# shellcheck shell=bash
# FNXC:M1LiveRun 2026-12-23-02:26:
# Single definition of the live `fn run` invocation, sourced by both the billable step and the credential-free build-job preflight.
# Run 51223296713 failed at startup because the billable step's ledger path (inside the runs directory) differed from what the credential-free check had exercised.
# Operator directive: exercise the exact live command configuration credential-free, changing only the credentials and the spending limit.
# So both callers build argv here from the same runner layout; the only parameter is the ceiling (the live value or a sub-request value), and only the caller's environment decides the credentials.
# Requires: RUNNER_TEMP RUNS LEDGER EV PREFIX TEST_APP MODEL PRICE_INPUT PRICE_CACHED PRICE_OUTPUT MAX_OUTPUT_TOKENS THINKING MAX_DURATION_MINUTES.
# FNXC:M1LiveRun 2026-12-23-07:12: operator performance-first directive: the live command passes --thinking "$THINKING" (reasoning_effort on every planner, coder and reviewer request); the dispatch-boundary check verifies it in the captured request.

# m1_live_command CEILING_USD: sets M1_START (argv after `fn`), M1_COMMON, M1_SPEND and M1_RUNOPTS.
m1_live_command() {
  local ceiling="${1:?ceiling}"
  local v
  for v in RUNNER_TEMP RUNS LEDGER EV PREFIX TEST_APP MODEL PRICE_INPUT PRICE_CACHED PRICE_OUTPUT MAX_OUTPUT_TOKENS THINKING MAX_DURATION_MINUTES; do
    [[ -n "${!v:-}" ]] || { echo "m1_live_command: $v is not set" >&2; return 1; }
  done
  M1_COMMON=(--source-scope "$RUNNER_TEMP/m1-in/execution-task.md.scope.json" --runs-dir "$RUNS" --json)
  # The engine refuses a ledger inside the runs directory (bindLedger); LEDGER is a sibling controller directory.
  M1_SPEND=(--max-cost-usd "$ceiling" --budget-ceiling "$ceiling" --budget-ledger "$LEDGER"
            --price-input "$PRICE_INPUT" --price-cached "$PRICE_CACHED" --price-output "$PRICE_OUTPUT" --max-output-tokens "$MAX_OUTPUT_TOKENS")
  # Every provider exchange (bodies only) is recorded into the scanned evidence directory; no browser review (the byte reservation is proven for text/JSON only).
  M1_RUNOPTS=(--no-browser-review --record-exchanges "$EV/exchanges.json")
  M1_START=(run --repo "$TEST_APP" --base main --task-file "$RUNNER_TEMP/m1-in/execution-task.md" --model "$MODEL" --thinking "$THINKING" "${M1_SPEND[@]}" "${M1_RUNOPTS[@]}"
            --max-duration-minutes "$MAX_DURATION_MINUTES" --pr --draft)
}

# m1_controller_setup: directories, delivery credential helper and the controller environment, identical for both callers.
# Delivery pushes use the global git config; the helper reads GH_TOKEN from the controller environment, so no token is written to disk.
m1_controller_setup() {
  mkdir -p "$RUNS" "$(dirname "$LEDGER")" "$EV" || return 1
  # FNXC:M1LiveRun 2026-12-23-03:21: idempotent (CI run 51235040241: a second call in one job failed on the multi-valued key); the result is the same reset-then-gh helper list every time.
  git config --global --replace-all credential.https://github.com.helper '' || return 1
  git config --global --add credential.https://github.com.helper '!gh auth git-credential' || return 1
  # Values are captured before the unset loop: PREFIX and RUNS are themselves unset by it.
  M1_CTL_PATH="/opt/fusion-node/bin:$PREFIX/bin:/usr/bin:/bin"
  M1_CTL_RUNS="$RUNS"
}

# controller CMD...: runs CMD with an allowlisted environment built by unsetting, so no secret ever appears in argv or /proc/*/cmdline.
controller() {
  (
    for v in $(compgen -e); do
      case "$v" in PATH|HOME|LANG|OPENAI_API_KEY|GH_TOKEN|FUSION_RUNS_DIR) ;; *) unset "$v" 2>/dev/null ;; esac
    done
    export PATH="$M1_CTL_PATH" LANG=C.UTF-8 FUSION_RUNS_DIR="$M1_CTL_RUNS"
    exec "$@"
  )
}
