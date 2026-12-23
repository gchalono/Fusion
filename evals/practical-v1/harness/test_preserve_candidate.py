from __future__ import annotations

import json
import base64
import hashlib
import os
import subprocess
import sys
from pathlib import Path


SCRIPT = Path(__file__).with_name("preserve-candidate.py")


def git(repo: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(["git", "-C", str(repo), *args], check=check, capture_output=True)


def test_snapshot_recovers_text_binary_and_untracked_after_push_rejection(tmp_path: Path) -> None:
    repo = tmp_path / "candidate"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.name", "snapshot-test")
    git(repo, "config", "user.email", "snapshot-test@invalid")
    (repo / "README.md").write_text("base\n")
    (repo / ".gitignore").write_text("ignored.txt\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "base")
    base = git(repo, "rev-parse", "HEAD").stdout.decode().strip()

    (repo / "README.md").write_text("candidate text\n")
    (repo / "image.bin").write_bytes(bytes(range(256)) + b"\x00\xff")
    (repo / "new-source.py").write_text("print('untracked')\n")
    (repo / "ignored.txt").write_text("excluded by gitignore\n")
    metadata = tmp_path / "arm.json"
    metadata.write_text(json.dumps({"task": "TEST", "arm": "direct", "start": base, "model": "test-model"}))
    artifact = tmp_path / "candidate-artifact"
    subprocess.run([sys.executable, str(SCRIPT), "--repo", str(repo), "--base", base, "--metadata", str(metadata), "--out", str(artifact)], check=True)

    # Model the publication permission failure after preservation completed.
    remote = tmp_path / "protected-remote.git"
    subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)
    hook = remote / "hooks" / "pre-receive"
    hook.write_text("#!/bin/sh\necho simulated protected branch rejection >&2\nexit 1\n")
    hook.chmod(0o755)
    rejected = git(repo, "push", str(remote), "HEAD:refs/heads/protected", check=False)
    assert rejected.returncode != 0
    assert b"simulated protected branch rejection" in rejected.stderr

    manifest = json.loads((artifact / "manifest.json").read_text())
    assert manifest["baseCommit"] == base
    assert manifest["baseTreeSha"] == git(repo, "rev-parse", f"{base}^{{tree}}").stdout.decode().strip()
    patch = (artifact / manifest["patch"]["file"]).read_bytes()
    assert manifest["patch"]["bytes"] == len(patch)
    assert manifest["patch"]["sha256"] == hashlib.sha256(patch).hexdigest()
    assert "image.bin" in (artifact / "manifest.json").read_text()
    copied_record = json.loads(metadata.read_text())["candidateArtifact"]
    assert copied_record["candidateTreeSha"] == manifest["candidateTreeSha"]
    assert copied_record["patchBase64"] == base64.b64encode(patch).decode("ascii")

    restored = tmp_path / "restored"
    git(tmp_path, "clone", "-q", str(repo), str(restored))
    git(restored, "checkout", "--detach", base)
    recovered_patch = tmp_path / "recovered.patch"
    recovered_patch.write_bytes(base64.b64decode(copied_record["patchBase64"]))
    subprocess.run(["git", "-C", str(restored), "apply", "--binary", str(recovered_patch)], check=True)
    git(restored, "add", "-A")
    restored_tree = git(restored, "write-tree").stdout.decode().strip()
    assert restored_tree == manifest["candidateTreeSha"]
    assert (restored / "image.bin").read_bytes() == bytes(range(256)) + b"\x00\xff"
    assert (restored / "new-source.py").exists()
    assert not (restored / "ignored.txt").exists()
