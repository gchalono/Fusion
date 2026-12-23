#!/usr/bin/env bash
# FNXC:M1BehaviorChecks 2026-12-23-01:18:
# Reproducible discrimination audit for the three operator checks (no sandbox, no network beyond loopback, no secrets).
# Builds the SPEC-following test fixture plus one defect per variant (fixture-server.js mode.txt) and judges each with the candidate engine's own behavioralContract/propertyInputs, in observeBehavior's order.
# The fixture is a test double written for this audit from the public SPEC only; it is not the candidate and not acceptance material.
# Usage: run.sh <fusion-checkout-at-candidate-37419259> [scratch-dir]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; fusion="$1"; work="${2:-$(mktemp -d)}"
modes="correct health-extra-key login-validates-email hardcoded-port health-wrong-body crash-after-4 html-404 extra-key-404 table-404 leak-password short-password-ok lax-email no-dup-check short-token accept-any-token"
for m in $modes; do mkdir -p "$work/$m"; cp "$here/fixture-server.js" "$work/$m/server.js"; cp "$here/fixture-package.json" "$work/$m/package.json"; echo "$m" > "$work/$m/mode.txt"; done
mkdir -p "$work/unchanged-empty" "$work/no-start-script"; echo '{"name":"x"}' > "$work/no-start-script/package.json"
cd "$fusion/packages/engine"
ENGINE_BEHAVIOR_EVIDENCE="$fusion/packages/engine/src/autonomous-run/behavior-evidence.ts" TMPDIR="$work" \
  npx tsx "$here/judge.mts" "$here/../../source-scope.json" "$work/unchanged-empty" $(for m in $modes; do printf '%s ' "$work/$m"; done) "$work/unchanged-empty" "$work/no-start-script"
