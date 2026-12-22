#!/usr/bin/env bash
# No provider requests, cloud resources or publication. Logs are outside git.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
OUT="${1:-/tmp/fusion-browser-release-$(git rev-parse --short=12 HEAD)}"
mkdir -p "$OUT" || exit 2
export CI=1 PI_OFFLINE=1 NODE_OPTIONS=--max-old-space-size=8192
unset OPENAI_API_KEY ANTHROPIC_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY
printf 'head=%s\ntree=%s\nnode=%s\npython=%s\npnpm=%s\n' \
  "$(git rev-parse HEAD)" "$(git rev-parse HEAD^{tree})" "$(node -v)" "$(python3 --version)" "$(corepack pnpm --version)" > "$OUT/environment.txt"
fail=0
run() {
  name="$1"; shift
  printf '%s\t%s\n' "$name" "$*" >> "$OUT/commands.txt"
  start=$(date +%s)
  "$@" > "$OUT/$name.log" 2>&1
  rc=$?
  elapsed=$(( $(date +%s) - start ))
  printf '%s exit=%s seconds=%s\n' "$name" "$rc" "$elapsed" | tee -a "$OUT/results.txt"
  if [ "$rc" -ne 0 ]; then fail=1; fi
}
run relay-source node scripts/test-browser-relay-source.mjs
run static-changeset node scripts/check-changeset-format.mjs
run static-date node scripts/check-fnxc-future-dates.mjs
run static-comments node scripts/check-no-comment-assertions-in-tests.mjs
run static-quarantine node scripts/check-quarantine-ledger.mjs --strict
run lint corepack pnpm lint
run typecheck corepack pnpm typecheck
(
  cd packages/engine || exit 2
  run browser-unit node_modules/.bin/vitest run src/autonomous-run/__tests__/browser.test.ts --maxWorkers=1
)
printf 'Evidence directory: %s\n' "$OUT"
exit "$fail"
