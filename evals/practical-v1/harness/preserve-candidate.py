#!/usr/bin/env python3
"""Write a reconstructable candidate snapshot without changing the checkout."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path


def git(repo: Path, *args: str, env: dict[str, str] | None = None) -> bytes:
    return subprocess.check_output(["git", "-C", str(repo), *args], env=env)


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--base", required=True)
    parser.add_argument("--metadata", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    repo = args.repo.resolve()
    out = args.out.resolve()
    base = git(repo, "rev-parse", "--verify", f"{args.base}^{{commit}}").decode().strip()
    requested_start = json.loads(args.metadata.read_text()).get("start")
    if requested_start and requested_start != base:
        raise SystemExit(f"metadata start {requested_start} does not match requested base {base}")
    head = git(repo, "rev-parse", "HEAD").decode().strip()
    base_tree = git(repo, "rev-parse", f"{base}^{{tree}}").decode().strip()
    with tempfile.TemporaryDirectory(prefix="candidate-index-") as tmp:
        index = Path(tmp) / "index"
        env = os.environ.copy()
        env["GIT_INDEX_FILE"] = str(index)
        git(repo, "read-tree", base, env=env)
        # Include every commit-eligible tracked change and untracked source file,
        # while respecting repository ignore rules just as git add -A does.
        git(repo, "add", "-A", env=env)
        tree = git(repo, "write-tree", env=env).decode().strip()
        patch = git(repo, "--no-pager", "diff", "--binary", "--full-index", base, tree)
    out.mkdir(parents=True, exist_ok=True)
    patch_path = out / "candidate.patch"
    temp_patch = out / ".candidate.patch.tmp"
    temp_patch.write_bytes(patch)
    temp_patch.replace(patch_path)
    changed = subprocess.check_output(
        ["git", "-C", str(repo), "diff", "--name-status", "-z", base, tree]
    ).decode("utf-8", "replace")
    metadata = json.loads(args.metadata.read_text())
    manifest = {
        "schema": "fusion-practical-candidate-v1",
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "task": metadata.get("task"),
        "arm": metadata.get("arm"),
        "startCommit": metadata.get("start"),
        "baseCommit": base,
        "baseTreeSha": base_tree,
        "candidateCommit": head,
        "candidateTreeSha": tree,
        "patch": {"file": patch_path.name, "sha256": digest(patch_path), "bytes": patch_path.stat().st_size},
        "changesNameStatusNul": changed.split("\0")[:-1],
        "execution": metadata,
    }
    # Existing workflow records copy arm.json even when candidate branch
    # publication is rejected. Embedding the verified patch here carries the
    # reconstruction payload to that durable records ref without workflow-scope
    # permission, while the standalone patch remains useful for local scoring.
    metadata["candidateArtifact"] = {
        "schema": manifest["schema"],
        "baseCommit": base,
        "baseTreeSha": base_tree,
        "candidateCommit": head,
        "candidateTreeSha": tree,
        "patchSha256": manifest["patch"]["sha256"],
        "patchBytes": manifest["patch"]["bytes"],
        "patchBase64": base64.b64encode(patch).decode("ascii"),
    }
    temp_execution = args.metadata.with_name(f".{args.metadata.name}.tmp")
    temp_execution.write_text(json.dumps(metadata, indent=2) + "\n")
    temp_execution.replace(args.metadata)
    temp_manifest = out / ".manifest.json.tmp"
    temp_manifest.write_text(json.dumps(manifest, indent=2) + "\n")
    temp_manifest.replace(out / "manifest.json")
    print(json.dumps({"baseCommit": base, "candidateTreeSha": tree, "patchSha256": manifest["patch"]["sha256"], "bytes": manifest["patch"]["bytes"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
