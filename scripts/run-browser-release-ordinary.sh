#!/usr/bin/env bash
# No provider requests, cloud resources or publication. Logs are outside git.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
OUT="${1:-/tmp/fusion-browser-release-$(git rev-parse --short=12 HEAD)}"
mkdir -p "$OUT/bin" || exit 2
# Workspace lifecycle scripts spawn "pnpm" directly. Provide a temporary shim
# in PATH instead of requiring corepack enable to modify the host.
printf '#!/bin/sh\nexec corepack pnpm "$@"\n' > "$OUT/bin/pnpm"
chmod 755 "$OUT/bin/pnpm"
export PATH="$OUT/bin:$PWD/node_modules/.bin:$PATH"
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
run browser-unit bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/browser.test.ts --maxWorkers=1 --reporter=verbose'
# The full review/findings/snapshot suites execute runAutonomousTask, which
# correctly refuses unqualified hosts lacking namespace + cgroup enforcement.
# Do not count those refusals as ordinary unit failures or silently skip the
# suites: they remain mandatory in rc3-qualified-validation.sh.
run review-pure bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/behavior-challenge.test.ts --maxWorkers=1 --reporter=verbose'
run review-parser bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/review-malformed.test.ts --testNamePattern="parseReview: unusable verdicts are never approvals" --maxWorkers=1 --reporter=verbose'
run review-diff-pure bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/review-diff.test.ts --testNamePattern="review diff partition" --maxWorkers=1 --reporter=verbose'
printf 'Evidence directory: %s\n' "$OUT"
for file in "$OUT"/*.log; do
  echo "== $(basename "$file") result summary =="
  grep -E "Test Files|Tests |Skipped|Skipped Tests|passed|failed" "$file" | tail -n 8 || true
done > "$OUT/test-summary.txt"
exit "$fail"
