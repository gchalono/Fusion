#!/usr/bin/env bash
# RC3 restricted release: existing qualified Linux host only. No infrastructure
# provisioning, model calls, publishing, tags or protected acceptance challenges.
# This is pre-freeze evidence only; NOT the independent Original Codex acceptance.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
EXPECTED_HEAD="${1:?Usage: bash scripts/rc3-qualified-validation.sh <exact-40-char-sha> <output-dir> <pilot-checkout>}"
OUT="${2:?missing absolute evidence directory}"
PILOT="${3:?missing existing dealspec-pilot checkout}"
[[ "$EXPECTED_HEAD" =~ ^[a-f0-9]{40}$ ]] || { echo "invalid exact SHA" >&2; exit 2; }
[[ "$OUT" = /* && "$PILOT" = /* ]] || { echo "output and pilot paths must be absolute" >&2; exit 2; }
[[ "$(git rev-parse HEAD)" = "$EXPECTED_HEAD" ]] || { echo "HEAD mismatch" >&2; exit 2; }
[[ -z "$(git status --porcelain)" ]] || { echo "dirty worktree" >&2; exit 2; }
[[ "$(uname -s)" = Linux && "$(uname -m)" = x86_64 ]] || { echo "qualified Linux x64 required" >&2; exit 2; }
[[ "$(node --version)" = v22.24.0 ]] || { echo "pinned Node 22.24.0 required" >&2; exit 2; }
[[ "$(corepack pnpm --version)" = 10.33.0 ]] || { echo "pinned pnpm 10.33.0 required" >&2; exit 2; }
[[ -f "$PILOT/fusion/rc3/preflight.sh" ]] || { echo "missing authorized RC3 preflight" >&2; exit 2; }
[[ -n "${FUSION_PG_TEST_URL_BASE:-}" ]] || { echo "Postgres URL missing: PG gate must not silently skip" >&2; exit 2; }
[[ "$(id -u)" -ne 0 ]] || { echo "run checks as non-root worker" >&2; exit 2; }
# Verify the mandatory PG service actually accepts TCP before running its gate.
node -e 'const net=require("node:net");const u=new URL(process.env.FUSION_PG_TEST_URL_BASE);const s=net.connect(Number(u.port||5432),u.hostname);s.setTimeout(3000);s.once("connect",()=>{s.destroy();process.exit(0)});for(const ev of ["error","timeout"])s.once(ev,()=>{s.destroy();process.exit(1)})' || { echo "PG unreachable" >&2; exit 2; }
# A TCP listener is not proof PostgreSQL authentication or DDL works.
command -v psql >/dev/null || { echo "psql unavailable; PG gate could skip" >&2; exit 2; }
[[ "$(psql "$FUSION_PG_TEST_URL_BASE/postgres" -Atc 'SELECT 1' 2>/dev/null)" = 1 ]] || { echo "PostgreSQL authentication failed" >&2; exit 2; }
mkdir -p "$OUT/logs"
OUT="$(realpath "$OUT")"
cat > "$OUT/identity.txt" <<EOF
head=$(git rev-parse HEAD)
tree=$(git rev-parse HEAD^{tree})
branch=$(git symbolic-ref --quiet --short HEAD || echo DETACHED)
node=$(node --version)
pnpm=$(corepack pnpm --version)
python=$(/usr/bin/python3 --version)
host=$(uname -a)
cgroup=$(stat -fc %T /sys/fs/cgroup)
utc=$(date -u +%FT%TZ)
EOF
: > "$OUT/results.tsv"
export CI=1 PI_OFFLINE=1 NODE_OPTIONS=--max-old-space-size=8192
unset ANTHROPIC_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY OPENAI_API_KEY || true
# Never use the ambient 'pnpm' availability as an implicit release prerequisite.
mkdir -p "$OUT/bin"
printf '#!/bin/sh\nexec corepack pnpm "$@"\n' > "$OUT/bin/pnpm"
chmod 755 "$OUT/bin/pnpm"
export PATH="$OUT/bin:$PWD/node_modules/.bin:$PATH"

run() {
  local name="$1"; shift
  local rc=0
  printf '%s: %q ' "$name" "$@" >> "$OUT/commands.txt"
  printf '\n' >> "$OUT/commands.txt"
  "$@" > "$OUT/logs/$name.log" 2>&1 || rc=$?
  printf '%s\t%s\n' "$name" "$rc" | tee -a "$OUT/results.tsv"
  return "$rc"
}
require_executed() {
  local name="$1"
  local log="$OUT/logs/$name.log"
  # Vitest exit zero is insufficient; an entirely skipped project is not evidence.
  grep -Eq 'Tests[[:space:]].*[1-9][0-9]* passed' "$log" || {
    echo "No nonempty passing Vitest test summary for $name" >> "$OUT/failures.txt"; return 1;
  }
  if grep -Eq 'Tests[[:space:]].*[1-9][0-9]* skipped|Test Files[[:space:]].*[1-9][0-9]* skipped' "$log"; then
    echo "Mandatory test skipped in $name" >> "$OUT/failures.txt"; return 1
  fi
}
failed=0
# Reuse the operator-approved product preflight. Never bypass it.
if ! run host-preflight sudo -n env WORKER_USER="$(id -un)" NODE_BIN="$(dirname "$(command -v node)")" bash "$PILOT/fusion/rc3/preflight.sh"; then
  echo "QUALIFICATION BLOCKED: see $OUT/logs/host-preflight.log" >&2
  exit 1
fi
grep -q 'PREFLIGHT OK' "$OUT/logs/host-preflight.log" || { echo "PREFLIGHT OK absent" >&2; exit 1; }
if ! run ordinary bash scripts/run-browser-release-ordinary.sh "$OUT/ordinary"; then failed=1; fi
for name in build smoke-boot gate; do
  case "$name" in
    build) cmd=(pnpm build);;
    smoke-boot) cmd=(pnpm smoke:boot);;
    gate) cmd=(pnpm test:gate);;
  esac
  if ! run "$name" "${cmd[@]}"; then failed=1; fi
done
if ! run engine-autonomous bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/ --maxWorkers=3'; then failed=1; fi
if ! run adversarial bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/browser-sandbox.slow.test.ts src/autonomous-run/__tests__/browser-evidence-integrity.slow.test.ts src/autonomous-run/__tests__/browser-network-isolation.slow.test.ts --maxWorkers=1'; then failed=1; fi
if ! require_executed adversarial; then failed=1; fi
for i in 1 2 3; do
  name="browser-e2e-$i"
  if ! run "$name" bash -c 'cd packages/engine && node_modules/.bin/vitest run src/autonomous-run/__tests__/autonomous-run-browser.e2e.slow.test.ts --maxWorkers=1'; then failed=1; fi
  if ! require_executed "$name"; then failed=1; fi
done
if ! run full-regression pnpm test:full; then failed=1; fi
# No release/publish commands. Artifact build only. The exact installed CLI
# provenance and two-host offline reproduction remain separate frozen-head gates.
if ! run cli-build pnpm --filter @runfusion/fusion build:package; then failed=1; fi
if ! run cli-pack pnpm --filter @runfusion/fusion pack --pack-destination "$OUT"; then failed=1; fi
if ! find "$OUT" -maxdepth 1 -type f -name '*.tgz' -print -quit | grep -q .; then
  echo "CLI package tarball missing" >> "$OUT/failures.txt"; failed=1
fi
grep -hE 'Test Files|Tests[[:space:]]|failed|skipped' "$OUT"/logs/*.log > "$OUT/test-counts.txt" || true
if [[ "$failed" != 0 || -s "$OUT/failures.txt" ]]; then
  printf 'BLOCKED: required evidence missing or failed (head %s)\n' "$EXPECTED_HEAD" | tee "$OUT/disposition.txt"
else
  printf 'PREFREEZE GATES COMPLETE; OFFICIAL REPRODUCTION AND INDEPENDENT ACCEPTANCE STILL REQUIRED (head %s)\n' "$EXPECTED_HEAD" | tee "$OUT/disposition.txt"
fi
find "$OUT" -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > "$OUT/SHA256SUMS"
if [[ "$failed" != 0 || -s "$OUT/failures.txt" ]]; then exit 1; fi
