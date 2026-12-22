#!/usr/bin/env bash
# FNXC:AutonomousRunDemo 2026-12-22-02:09:
# Reproducible supervised demonstration of `fn run` on a sanitized synthetic repository with mocked inference.
# Everything but the model is real: controller sessions, the sandboxed worker, the operator source scope and behavioral check, verification, review, Git delivery to a local bare remote.
# The model is a scripted loopback server reached through the controller's fixed endpoint; no network, no credentials, no paid inference.
# Part 1 delivers a reviewed change; part 2 shows the controller refusing a reviewer's wrong approval.
# FNXC:AutonomousRunDemo 2026-12-22-03:09:
# Part 3 shows the sandboxed behavioral differential catching a regression the visible tests miss and driving the repair.
#
# Usage (from packages/engine, as an unprivileged user with a fusion-workers cgroup delegation):
#   bash src/autonomous-run/__tests__/fixtures/supervised-demo.sh [scratch-dir]
set -euo pipefail
cd "$(dirname "$0")/../../../.."
OUT="${1:-$(mktemp -d "${TMPDIR:-/tmp}/fusion-demo-XXXXXX")}"
mkdir -p "$OUT/deliver/home" "$OUT/refuse/home" "$OUT/differential/home"
FIX=src/autonomous-run/__tests__/fixtures

section() { printf '\n==== %s ====\n' "$1"; }

section "1. Supervised delivery (scenario: happy)"
HOME="$OUT/deliver/home" FUSION_QUIET=1 node --import tsx "$FIX/e2e-driver.ts" happy "$OUT/deliver" > "$OUT/deliver/driver.out"
RUN=$(find "$OUT/deliver/runs" -mindepth 1 -maxdepth 1 -type d ! -name '.*' | head -1)
BRANCH=$(git -C "$OUT/deliver/remote.git" for-each-ref --format='%(refname:short)' refs/heads/fusion/)
echo "run directory: $RUN"
echo "delivered branch: $BRANCH"
section "1a. Run report (report.md)"
cat "$RUN/report.md"
section "1b. Delivered commit and diff against the base, read from the remote"
git -C "$OUT/deliver/remote.git" log -1 --format='%H%n%s%n%n%(trailers:only,unfold)' "$BRANCH"
git -C "$OUT/deliver/remote.git" diff --stat main "$BRANCH"
git -C "$OUT/deliver/remote.git" diff main "$BRANCH" -- calc.py
section "1c. Event trail (phases and controller decisions)"
node -e 'for (const l of require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n")) { const e = JSON.parse(l); if (e.type !== "agent-tool") console.log(`${e.phase} ${e.type}: ${String(e.message ?? "").slice(0, 140)}`); }' "$RUN/events.jsonl"

section "2. Supervised refusal (offline eval case: weak-tests-wrong-approval)"
HOME="$OUT/refuse/home" FUSION_QUIET=1 node --import tsx "$FIX/offline-eval/driver.ts" weak-tests-wrong-approval "$OUT/refuse" > "$OUT/refuse/driver.out"
node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").find(x=>x.startsWith("EVAL_RESULT "));const r=JSON.parse(l.slice(12));console.log(JSON.stringify({outcome:r.outcome,failureReason:r.failureReason,reviews:r.reviews,fusion:r.fusion,rawModelBaseline:r.baseline},null,2))' "$OUT/refuse/driver.out"
echo "nothing pushed: $(git -C "$OUT/refuse/remote.git" for-each-ref --format='%(refname:short)' refs/heads/ | tr '\n' ' ')"

section "3. Behavioral differential (scenario: differential)"
HOME="$OUT/differential/home" FUSION_QUIET=1 node --import tsx "$FIX/e2e-driver.ts" differential "$OUT/differential" > "$OUT/differential/driver.out"
DRUN=$(find "$OUT/differential/runs" -mindepth 1 -maxdepth 1 -type d ! -name '.*' | head -1)
node -e 'for (const l of require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n")) { const e = JSON.parse(l); if (/^(differential|repair|verify|commit|push)/.test(e.type)) console.log(`${e.phase} ${e.type}: ${String(e.message ?? "").slice(0, 140)}`); }' "$DRUN/events.jsonl"
sed -n '/^## Behavioral differential/,/^## /p' "$DRUN/report.md" | sed '$d'

section "Done"
echo "All artifacts kept under $OUT"
