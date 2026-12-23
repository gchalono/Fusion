#!/usr/bin/env bash
# FNXC:M1LiveRun 2026-12-23-02:38:
# Fetches one public commit by full SHA, anonymously, and verifies it. Used by the post-delivery acceptance job for the delivered PR head,
# and by the build job for the empty base commit, so the anonymous fetch-by-SHA path is proven before any approval.
# Usage: fetch-commit.sh OWNER/REPO SHA DEST
set -euo pipefail
repo="$1"; sha="$2"; dest="$3"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "fetch-commit: not a full SHA: $sha" >&2; exit 1; }
mkdir -p "$dest"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
git -C "$dest" init -q
git -C "$dest" fetch -q --depth=1 "https://github.com/$repo.git" "$sha"
git -C "$dest" -c advice.detachedHead=false checkout -q --detach FETCH_HEAD
test "$(git -C "$dest" rev-parse HEAD)" = "$sha"
echo "fetched $repo@$sha ($(git -C "$dest" ls-files | wc -l) tracked files)"
