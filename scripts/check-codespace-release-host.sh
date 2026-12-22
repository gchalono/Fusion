#!/usr/bin/env bash
# Offline, non-destructive environment probe for Fusion's restricted release.
# It does NOT claim sandbox equivalence merely from unshare --user success.
set -u
failures=0
warn() { printf 'BLOCKED: %s\n' "$*"; failures=$((failures+1)); }
section() { printf '\n== %s ==\n' "$*"; }
section "identity"
printf 'UTC: '; date -u +'%FT%TZ'
printf 'checkout: '; git rev-parse HEAD || true
printf 'tree: '; git rev-parse HEAD^{tree} || true
uname -sm
id
section "runtime"
node -v || warn "Node missing"
corepack --version || warn "corepack missing"
corepack pnpm --version || warn "pnpm unavailable"
python3 --version || warn "Python unavailable"
printf '/usr/bin/python3: '; readlink -f /usr/bin/python3 || true
if command -v chromium >/dev/null 2>&1; then chromium --version; elif command -v google-chrome >/dev/null 2>&1; then google-chrome --version; else warn "Chromium unavailable"; fi
section "Linux namespace controls"
for mode in "-Urn" "-n" "-m" "-p -f" "-i" "-u"; do
  # Split known static flags only, not arbitrary user data.
  echo "unshare $mode true"
  if unshare $mode true; then echo "PASS unshare $mode"; else warn "unshare $mode refused"; fi
done
section "cgroup controls"
printf 'self: '; cat /proc/self/cgroup
printf 'filesystem: '; stat -fc %T /sys/fs/cgroup
for path in /sys/fs/cgroup/cgroup.controllers /sys/fs/cgroup/cgroup.subtree_control; do
  if [ -r "$path" ]; then printf '%s: ' "$path"; cat "$path"; fi
done
# Never modify the actual worker cgroup; test only a disposable child of our own.
cg=$(awk -F: '$1=="0" {print $3}' /proc/self/cgroup)
case "$cg" in
  /*) root="/sys/fs/cgroup$cg";;
  *) root="/sys/fs/cgroup";;
esac
probe="$root/fusion-release-probe-$$"
if mkdir "$probe" 2>/dev/null; then
  echo "PASS cgroup child creation"
  for ctl in memory.max pids.max cpu.max; do
    if [ -w "$probe/$ctl" ]; then echo "PASS writable $ctl"; else warn "cannot set $ctl"; fi
  done
  rmdir "$probe" || warn "cannot remove probe cgroup"
else
  warn "no delegated writable cgroup subtree at $root"
fi
section "additional tools"
for binary in git unshare newuidmap newgidmap bwrap strace; do
  command -v "$binary" || true
done
section "result"
if [ "$failures" -eq 0 ]; then
  echo "BASIC_HOST_PROBE_PASS (run repository's own sandbox and browser tests to establish compatibility)"
else
  echo "BASIC_HOST_PROBE_BLOCKED count=$failures (ordinary regression tests may still run)"
fi
# Environment probe is diagnostic. Exit nonzero if any prerequisite failed.
test "$failures" -eq 0
